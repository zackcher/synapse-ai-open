import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import initSqlJs, { type Database } from 'sql.js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Env } from '../cloudflare/native/types'
import { CloudStore } from '../cloudflare/native/store'
import { handle, authenticate, default as worker } from '../cloudflare/worker'
import { command } from '../cloudflare/native/api'
import { scheduled } from '../cloudflare/native/jobs'
import { editingPayload, klingPayload } from '../cloudflare/native/providers'

vi.mock('jose', async importOriginal => {
 const actual=await importOriginal<typeof import('jose')>()
 return {...actual,jwtVerify:vi.fn(async(token:string)=>({payload:{sub:token}}))}
})
const origin='https://studio.example.com'
const photo=new Uint8Array(readFileSync('samples/output/intro-frame.png'))
const movie=new Uint8Array(readFileSync('samples/output/synapse-sample-15s.mp4'))
const base64=(value:Uint8Array)=>Buffer.from(value).toString('base64')
let SQL:Awaited<ReturnType<typeof initSqlJs>>
beforeAll(async()=>{SQL=await initSqlJs({locateFile:()=>resolve('node_modules/sql.js/dist/sql-wasm.wasm')})})
afterEach(()=>vi.restoreAllMocks())

// Execute the production SQL unchanged, including leases and uniqueness constraints.
function d1(db:Database) {
 return {prepare(sql:string){
  const statement=(values:any[]=[])=>({
   bind(...args:any[]){return statement(args)},
   async all(){const query=db.prepare(sql);query.bind(values);const results:any[]=[];try{while(query.step())results.push(query.getAsObject())}finally{query.free()}return {results,success:true,meta:{}}},
   async first(){const query=db.prepare(sql);query.bind(values);try{return query.step()?query.getAsObject():null}finally{query.free()}},
   async run(){db.run(sql,values);return {success:true,meta:{changes:db.getRowsModified()}}}
  })
  return statement()
 }}
}
function r2() {
 const objects=new Map<string,{bytes:Uint8Array;httpMetadata:any;customMetadata:any}>()
 return {objects,
  async put(key:string,value:any,options:any={}){
   const bytes=value instanceof Uint8Array?value:new Uint8Array(await new Response(value instanceof Uint8Array?new Uint8Array(value).buffer:value).arrayBuffer())
   objects.set(key,{bytes,httpMetadata:options.httpMetadata||{},customMetadata:options.customMetadata||{}})
   return {key,size:bytes.length}
  },
  async delete(key:string){objects.delete(key)},
  async head(key:string){const data=objects.get(key);return data?{size:data.bytes.length,httpMetadata:data.httpMetadata,customMetadata:data.customMetadata,httpEtag:'"fixture"'}:null},
  async get(key:string,options?:{range:{offset:number;length:number}}){
   const data=objects.get(key);if(!data)return null
   const bytes=options?data.bytes.slice(options.range.offset,options.range.offset+options.range.length):data.bytes
   return {size:data.bytes.length,body:new Response(new Uint8Array(bytes).buffer).body,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),httpMetadata:data.httpMetadata}
  }
 }
}
function fixture(extra:Partial<Env>={}) {
 const db=new SQL.Database();db.run(readFileSync('cloudflare/migrations/0002_worker_native.sql','utf8'));db.run(readFileSync('cloudflare/migrations/0004_phase2a.sql','utf8'))
 const MEDIA=r2(),env={
  DB:d1(db),MEDIA,ASSETS:{fetch:async(request:Request)=>{
   const file=new URL(request.url).pathname.endsWith('.mp4')?movie:photo
   return new Response(new Uint8Array(file).buffer,{headers:{'Content-Type':file===movie?'video/mp4':'image/png','Content-Length':String(file.length)}})
  }},
  ACCESS_TEAM_DOMAIN:'team.cloudflareaccess.com',ACCESS_AUD:'fixture-audience',
  USE_MOCK_ETAPE_2:'false',SYNAPSE_ENABLE_GENERATION:'true',SYNAPSE_TEXT_KEY:'private-openai-test-secret',
  SYNAPSE_IMAGE_KEY:'private-image-test-secret',SYNAPSE_KLING_ACCESS_KEY:'private-kling-access',
  SYNAPSE_KLING_SECRET_KEY:'private-kling-secret',SYNAPSE_PUBLIC_ORIGIN:origin,...extra
 } as unknown as Env
 return {env,db,MEDIA}
}
function request(command:string,args:unknown,identity='alice'){
 return new Request(origin+'/api/command',{method:'POST',headers:{Origin:origin,'X-Synapse-Web':'1','Content-Type':'application/json','Cf-Access-Jwt-Assertion':identity},body:JSON.stringify({command,args})})
}
async function api(env:Env,name:string,args?:unknown,identity='alice') {
 const response=await handle(request(name,args,identity),env),body=await response.json() as any
 return {response,body,value:body.value}
}
async function account(env:Env,identity='alice'){return new CloudStore(env,await authenticate(new Request(origin,{headers:{'Cf-Access-Jwt-Assertion':identity}}),env))}
async function upload(env:Env,projectId:string,identity='alice'){
 const result=await api(env,'assets.import',{projectId,files:[{name:'Product.png',base64:base64(photo)}]},identity)
 expect(result.body.ok).toBe(true);expect(result.value.errors).toEqual([]);return result.value.assets[0]
}
const imageRequest=(projectId:string,assetId?:string)=>({requestId:crypto.randomUUID(),projectId,prompt:'Natural product scene by a window',model:'gpt-image-1.5',format:'portrait',referenceIds:[],productIds:assetId?[assetId]:[]})
async function due(store:CloudStore,id:string) {const job=await store.job(id);if(!job)throw Error('Missing test job');return store.saveJob(job,{nextPoll:Date.now()-1,leaseUntil:0})}
async function configuredUgc(env:Env){
 const project=(await api(env,'project.create',{name:'Bottle video'})).value,asset=await upload(env,project.id)
 const draft={productImageId:asset.id,productName:'Everyday bottle',facts:['Reusable bottle'],price:'$28',offer:'10% off',cta:'Shop now',presenterId:'mira',style:'Product spotlight',language:'English'}
 expect((await api(env,'ugc.update',{projectId:project.id,draft})).body.ok).toBe(true)
 expect((await api(env,'ugc.confirm',{projectId:project.id})).body.ok).toBe(true)
 const result=await api(env,'ugc.manualScript',{projectId:project.id})
 expect(result.body.ok).toBe(true);return {project,asset,ugc:result.value,draft}
}

describe('Cloudflare-native application integration',()=>{
 it('isolates owners and keeps credentials out of public snapshots',async()=>{
  const {env}=fixture(),project=(await api(env,'project.create',{name:'Private collection'})).value
  const snapshot=(await api(env,'snapshot')).value
  expect(snapshot.projects.map((p:any)=>p.id)).toContain(project.id)
  expect(snapshot.settings.keys).toEqual({text:true,image:true,jev:false})
  expect(JSON.stringify(snapshot)).not.toMatch(/private-openai-test-secret|private-image-test-secret|private-kling/)
  expect((await api(env,'snapshot',undefined,'bob')).value.projects).toEqual([])
  const forged=await api(env,'ugc.get',{projectId:project.id},'bob')
  expect(forged.response.status).toBe(400);expect(forged.body.error).toContain('unavailable in your account')
  const unsigned=await handle(new Request(origin+'/api/command',{method:'POST'}),env)
  expect(unsigned.status).toBe(401)
  const crossOrigin=request('snapshot',undefined);crossOrigin.headers.set('Origin','https://attacker.example')
  expect((await handle(crossOrigin,env)).status).toBe(403)
 })
 it('uploads, previews and downloads private R2 images through authenticated routes',async()=>{
  const {env,MEDIA}=fixture(),project=(await api(env,'project.create',{name:'Image collection'})).value,asset=await upload(env,project.id)
  const preview=(await api(env,'asset.preview',{id:asset.id,projectId:project.id})).value
  const download=(await api(env,'asset.download',{id:asset.id})).value
  expect(preview).toBe('/api/assets/'+asset.id);expect(download.url).toContain('download=1')
  expect([...MEDIA.objects.keys()]).toEqual([(await account(env)).key(asset.id)])
  const bytes=await handle(new Request(origin+preview,{headers:{'Cf-Access-Jwt-Assertion':'alice'}}),env)
  expect(bytes.status).toBe(200);expect(new Uint8Array(await bytes.arrayBuffer())).toEqual(photo)
  const saved=await handle(new Request(origin+download.url,{headers:{'Cf-Access-Jwt-Assertion':'alice'}}),env)
  expect(saved.headers.get('content-disposition')).toContain('Product.png')
  expect((await handle(new Request(origin+preview,{headers:{'Cf-Access-Jwt-Assertion':'bob'}}),env)).status).toBe(404)
  const carried=(await api(env,'image.useInVideo',{assetId:asset.id})).value,video=(await api(env,'ugc.get',{projectId:carried.id})).value
  const copied=await (await account(env)).require('assets',video.project.productImageId)
  expect(copied.projectId).toBe(carried.id);expect(copied.id).not.toBe(asset.id)
  expect(new Uint8Array(await (await env.MEDIA.get((await account(env)).key(copied.id)))!.arrayBuffer())).toEqual(photo)
 })
 it('persists one OpenAI background task and completes it after a Worker restart',async()=>{
  const {env,MEDIA}=fixture(),project=(await api(env,'project.create',{name:'Background image'})).value,asset=await upload(env,project.id),args=imageRequest(project.id,asset.id)
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,options)=>{
   const url=String(input)
   if(url==='https://api.openai.com/v1/responses'&&options?.method==='POST')return Response.json({id:'resp-image-1',status:'queued'})
   if(url==='https://api.openai.com/v1/responses/resp-image-1')return Response.json({id:'resp-image-1',status:'completed',output:[{type:'image_generation_call',result:base64(photo)}]})
   throw Error('Unexpected outbound request '+url)
  })
  const first=(await api(env,'image.start',args)).value,repeated=(await api(env,'image.start',args)).value
  expect(repeated.id).toBe(first.id)
  expect(fetcher.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(1)
  const submission=JSON.parse(fetcher.mock.calls[0][1]!.body as string)
  expect(submission).toMatchObject({background:true,store:true,tools:[{model:'gpt-image-1.5',size:'1024x1536',output_format:'jpeg'}]})
  expect(submission.input[0].content[0].text).toContain('4:5')
  expect(submission.input[0].content[1].image_url).toMatch(/^data:image\/png;base64,/)
  const restarted=await account(env);expect((await restarted.job(first.id))?.providerId).toBe('resp-image-1')
  await due(restarted,first.id)
  const state=(await command(new CloudStore(env,restarted.owner),'image.state',undefined,origin)).jobs[0]
  expect(state).toMatchObject({status:'ready',exportMode:'browser-fit',generatedWidth:720,generatedHeight:1280})
  expect(state.exportAssetId).toBe(state.assetId);expect(MEDIA.objects.has(restarted.key(state.assetId))).toBe(true)
  expect((await api(env,'image.start',args)).value.id).toBe(first.id)
  expect(fetcher.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(1)
 })
 it('does not automatically resubmit an ambiguous provider submission',async()=>{
  const {env}=fixture(),project=(await api(env,'project.create',{name:'Timeout image'})).value,args=imageRequest(project.id)
  const fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValue(new DOMException('Ambiguous network timeout','TimeoutError'))
  const first=(await api(env,'image.start',args)).value,store=await account(env)
  expect(first.status).toBe('interrupted');expect((await store.job(first.id))?.state).toBe('needs_review')
  expect(first.error).toContain('provider dashboard')
  expect((await api(env,'image.start',args)).value.id).toBe(first.id)
  await scheduled(env,origin);await api(env,'image.state')
  expect(fetcher).toHaveBeenCalledTimes(1)
 })
 it('advances persisted jobs on scheduled Cloudflare execution without an open browser',async()=>{
  const {env,MEDIA}=fixture(),project=(await api(env,'project.create',{name:'Offline image'})).value,args=imageRequest(project.id)
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_input,options)=>options?.method==='POST'?Response.json({id:'resp-cron',status:'queued'}):Response.json({id:'resp-cron',status:'completed',output:[{type:'image_generation_call',result:base64(photo)}]}))
  const job=(await api(env,'image.start',args)).value,store=await account(env)
  await due(store,job.id)
  const pending:Promise<unknown>[]=[]
  await worker.scheduled({} as any,env,{waitUntil:(promise:Promise<unknown>)=>pending.push(promise)} as any)
  await Promise.all(pending)
  const persisted=await new CloudStore(env,store.owner).job(job.id)
  expect(persisted?.state).toBe('ready');expect(MEDIA.objects.has(store.key(persisted!.result.assetId))).toBe(true)
  expect(fetcher.mock.calls.map(([,options])=>options?.method)).toEqual(['POST','GET'])
 })
 it('supports a grounded manual script and rejects cross-project images and unsupported video controls',async()=>{
  const {env}=fixture(),{project,ugc,draft}=await configuredUgc(env),other=(await api(env,'project.create',{name:'Other project'})).value
  expect(ugc.scenes.map((s:any)=>[s.start,s.duration])).toEqual([[0,5],[5,5],[10,5]])
  expect(ugc.creative.handoffs.map((h:any)=>h.agent)).toEqual(['Creative strategist','Art director','Video editor','Quality reviewer'])
  const forged=await api(env,'ugc.update',{projectId:other.id,draft})
  expect(forged.body.ok).toBe(false);expect(forged.body.error).toContain('selected collection')
  const fetcher=vi.spyOn(globalThis,'fetch')
  const scene=await api(env,'ugc.start',{projectId:project.id,sceneIndex:1})
  expect(scene.body.error).toContain('Individual scene regeneration is unavailable')
  const store=await account(env);await store.put('ugc',{...ugc,language:'French'})
  const unsupported=await api(env,'ugc.start',{projectId:project.id})
  expect(unsupported.body.error).toContain('English or Spanish');expect(fetcher).not.toHaveBeenCalled()
  const snapshot=(await api(env,'ugc.get',{projectId:project.id})).value
  expect(snapshot.capabilities).toMatchObject({backend:'cloudflare',languages:['English','Spanish'],sceneRegeneration:false,captions:false,offerOverlay:false})
 })
 it('submits Kling native audio and sends the structured edit plan to the external renderer',async()=>{
  const {env}=fixture({SYNAPSE_SHOTSTACK_KEY:'private-renderer-secret',SYNAPSE_MEDIA_SIGNING_KEY:'m'.repeat(32)}),{project,ugc}=await configuredUgc(env)
  const payload=klingPayload(env,ugc,base64(photo))
  expect(payload).toMatchObject({duration:'15',sound:'on',multi_shot:true,shot_type:'customize',model_name:'kling-v3'})
  expect(payload.multi_prompt.map(s=>[s.index,s.duration])).toEqual([[1,'5'],[2,'5'],[3,'5']])
  expect(payload.multi_prompt.every(s=>s.prompt.includes('Preserve the supplied product identity'))).toBe(true)
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,options)=>{
   const url=String(input)
   if(url==='https://api-singapore.klingai.com/v1/videos/image2video'&&options?.method==='POST')return Response.json({code:0,data:{task_id:'kling-task',task_status:'submitted'}})
   if(url==='https://api-singapore.klingai.com/v1/videos/image2video/kling-task')return Response.json({code:0,data:{task_status:'succeed',task_result:{videos:[{url:'https://cdn.klingai.com/provider.mp4'}]}}})
   if(url==='https://cdn.klingai.com/provider.mp4'||url==='https://shotstack-api-v1-output.s3-ap-southeast-2.amazonaws.com/final.mp4')return new Response(new Uint8Array(movie).buffer,{headers:{'Content-Type':'video/mp4','Content-Length':String(movie.length)}})
   if(url==='https://api.shotstack.io/edit/v1/render'&&options?.method==='POST')return Response.json({response:{id:'render-task'}})
   if(url==='https://api.shotstack.io/edit/v1/render/render-task?data=false')return Response.json({response:{status:'done',url:'https://shotstack-api-v1-output.s3-ap-southeast-2.amazonaws.com/final.mp4'}})
   throw Error('Unexpected outbound request '+url)
  })
  const started=await api(env,'ugc.start',{projectId:project.id,requestId:crypto.randomUUID()})
  expect(started.body.ok).toBe(true)
  const store=await account(env);expect((await store.job(started.value.id))?.providerId).toBe('kling-task')
  await due(store,started.value.id);await scheduled(env,origin)
  const editing=await store.job(started.value.id)
  expect(editing).toMatchObject({state:'running',providerId:'render-task',params:{phase:'editing',generationId:'kling-task'}})
  const renderCall=fetcher.mock.calls.find(([input,options])=>String(input)==='https://api.shotstack.io/edit/v1/render'&&options?.method==='POST')!
  expect((renderCall[1]!.headers as any)['x-api-key']).toBe('private-renderer-secret')
  const edit=JSON.parse(renderCall[1]!.body as string)
  expect(edit.output).toEqual({format:'mp4',size:{width:720,height:1280},fps:24})
  expect(edit.timeline.tracks[0].clips[0].asset).toMatchObject({type:'rich-caption',src:'alias://main'})
  expect(edit.timeline.tracks[1].clips.map((c:any)=>[c.start,c.length])).toEqual([[0,5],[5,5],[10,5]])
  expect(edit.timeline.tracks[2].clips[0].asset.src).toMatch(/\/api\/render-source\/[a-f0-9]{64}\//)
  const signed=await handle(new Request(edit.timeline.tracks[2].clips[0].asset.src),env)
  expect(signed.status).toBe(200)
  await due(store,started.value.id);await scheduled(env,origin)
  expect((await store.job(started.value.id))?.state).toBe('ready')
  const review=(await api(env,'ugc.get',{projectId:project.id})).value
  expect(review.project.step).toBe('Review');expect(review.project.videoPath).toBe('/api/ugc/'+project.id+'/video')
  const download=await handle(new Request(origin+review.project.videoPath+'?download=1',{headers:{'Cf-Access-Jwt-Assertion':'alice'}}),env)
  expect(download.status).toBe(200);expect(new Uint8Array(await download.arrayBuffer())).toEqual(movie)
  expect(fetcher.mock.calls.filter(([,options])=>options?.method==='POST')).toHaveLength(2)
  expect(editingPayload(ugc,'https://source.example/video').timeline.tracks[2].clips[0].asset).toMatchObject({type:'video',volume:1})
 })
 it('allows only one paid submission when two requests race for one project',async()=>{
  const {env}=fixture(),project=(await api(env,'project.create',{name:'Concurrent collection'})).value
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({id:'resp-only-one',status:'queued'}))
  const results=await Promise.all([api(env,'image.start',imageRequest(project.id)),api(env,'image.start',imageRequest(project.id))])
  expect(results.filter(r=>r.body.ok)).toHaveLength(1);expect(results.filter(r=>!r.body.ok)).toHaveLength(1)
  expect(fetcher).toHaveBeenCalledTimes(1);expect(await (await account(env)).jobs()).toHaveLength(1)
 })
 it('persists and resumes an automatic script before returning to configuration',async()=>{
  const {env}=fixture(),{project}=await configuredUgc(env)
  const scenes=[{title:'Introduction',narration:'Meet the everyday bottle.',visualPrompt:'Presenter introduces the supplied product.'},{title:'Daily use',narration:'A reusable bottle for your routine.',visualPrompt:'Natural product detail.'},{title:'Offer',narration:'Save ten percent. Shop now.',visualPrompt:'Presenter holds the product.'}]
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(_input,options)=>options?.method==='POST'?Response.json({id:'resp-script',status:'queued'}):Response.json({id:'resp-script',status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({scenes})}]}]}))
  expect((await api(env,'ugc.script',{projectId:project.id,requestId:crypto.randomUUID()})).body.ok).toBe(true)
  const store=await account(env),job=(await store.jobs('script'))[0]
  expect(job.providerId).toBe('resp-script')
  const payload=JSON.parse(fetcher.mock.calls[0][1]!.body as string)
  expect(payload).toMatchObject({background:true,store:true,text:{format:{type:'json_schema',name:'ugc_script',strict:true}}})
  await due(store,job.id);await scheduled(env,origin)
  const result=(await api(env,'ugc.get',{projectId:project.id})).value
  expect(result.project.step).toBe('Configure');expect(result.project.scenes.map((s:any)=>s.narration)).toEqual(scenes.map(s=>s.narration))
  expect(result.job.status).toBe('ready');expect(result.project.videoPath).toBeNull()
 })

})

it('keeps the entire interface and bundled samples private without an Access identity',async()=>{
 const {env}=fixture();
 for(const path of ['/', '/assets/app.js', '/samples/synapse-sample-15s.mp4']){
  const response=await handle(new Request(origin+path),env);expect(response.status).toBe(403);expect(await response.text()).toContain('Synapse AI is private');
 }
 const pending=fixture({ACCESS_AUD:'YOUR-ACCESS-APPLICATION-AUDIENCE'}).env;
 expect((await handle(new Request(origin,{headers:{'Cf-Access-Jwt-Assertion':'alice'}}),pending)).status).toBe(403);
})

it('prevents the retired UGC command from submitting a Kling 4.0 setting to the legacy endpoint',async()=>{
 const {env}=fixture({SYNAPSE_KLING_MODEL:'kling 4.0'})
 const fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Unexpected provider call'))
 const start=await api(env,'ugc.start',{projectId:crypto.randomUUID()})
 expect(start.response.status).toBe(400)
 expect(start.body.error).toContain('Use the Video stage to generate Kling 4.0 speech')
 expect(fetcher).not.toHaveBeenCalled()
})

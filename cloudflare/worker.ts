import { avatarReadiness, klingPackReadiness } from './native/phase2'
import { createRemoteJWKSet,jwtVerify } from 'jose'
import type { ExecutionContext,ScheduledController } from '@cloudflare/workers-types'
import type { Env } from './native/types'
import { CloudStore } from './native/store'
import { command } from './native/api'
import { phase1State,saveProject,savePrompt,startThinker,startImage,openaiRequest,phase1Models,diagnoseOpenAI } from './native/phase1'
import { bytesBase64 } from './native/codec'
import { handleThinkerRoute } from '../src/server/routes/thinker'
import { serveObject,verifySignedMediaUrl,videoKey } from './native/media'
import { scheduled } from './native/jobs'
import { phase2State, phase2Service, advancePhase2, scheduledPhase2, PipelineError } from './native/phase2'
import { handleVoiceoverRoute } from '../src/server/routes/voiceover'
import { handleVideoGenerationRoute, handleVideoFinishRoute } from '../src/server/routes/video-generation'
import { handleVideoStatusRoute } from '../src/server/routes/video-status'
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
const jwks=new Map<string,ReturnType<typeof createRemoteJWKSet>>()
export async function authenticate(request:Request,env:Env):Promise<string>{
 if(!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN||'')||!env.ACCESS_AUD||env.ACCESS_AUD.startsWith('YOUR-'))throw Error('Configure Cloudflare Access team and application audience to enable private workspaces.')
 const token=request.headers.get('Cf-Access-Jwt-Assertion')
 if(!token)throw Error('Sign in through Cloudflare Access, then reload Synapse.')
 const issuer='https://'+env.ACCESS_TEAM_DOMAIN
 if(!jwks.has(issuer))jwks.set(issuer,createRemoteJWKSet(new URL(issuer+'/cdn-cgi/access/certs')))
 const {payload}=await jwtVerify(token,jwks.get(issuer)!,{issuer,audience:env.ACCESS_AUD})
 if(!payload.sub)throw Error('The sign-in token has no user identity.')
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(payload.sub))
 return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
}
export async function readJson(request:Request){
 const limit=8*1024*1024
 if(Number(request.headers.get('Content-Length'))>limit)throw Error('Request exceeds the 5 MB media upload limit.')
 const reader=request.body?.getReader();if(!reader)throw Error('JSON body is required.')
 const chunks:Uint8Array[]=[];let length=0
 for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>limit){await reader.cancel();throw Error('Request exceeds the 5 MB media upload limit.')}chunks.push(value)}
 const bytes=new Uint8Array(length);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length}
 return JSON.parse(new TextDecoder().decode(bytes))
}

async function resolveThinkerReferences(store:CloudStore,payload:any,origin:string){
 let total=0
 for(const message of payload.input||[])for(const content of message.content||[]){
  if(content.type!=='input_image')continue
  const url=new URL(content.image_url)
  if(url.protocol!=='https:'||url.username||url.password)throw Error('Use HTTPS product/reference image URLs without embedded credentials.')
  if(url.origin!==origin)continue
  const match=url.pathname.match(/^\/api\/assets\/([a-f0-9-]{36})$/)
  if(!match)throw Error('Choose an uploaded image from your private workspace.')
  const asset=await store.require('assets',match[1])
  if(asset.kind!=='image')throw Error('The reference must be an image.')
  const object=await store.env.MEDIA.get(store.key(asset.id))
  if(!object)throw Error('This reference is missing from storage. Upload it again.')
  total+=object.size;if(total>5*1024*1024)throw Error('Combined image references must fit within 5 MB.')
  content.image_url='data:'+asset.mime+';base64,'+bytesBase64(new Uint8Array(await object.arrayBuffer()))
 }
 return payload
}

export async function handle(request:Request,env:Env,ctx?:Pick<ExecutionContext,'waitUntil'>):Promise<Response>{
 const url=new URL(request.url)
 if(url.pathname.startsWith('/internal/'))return json({ok:false,error:'The local rendering gateway has been removed from production.'},404)
 const signed=url.pathname.match(/^\/api\/render-source\/([a-f0-9]{64})\/([a-f0-9-]{36})$/)
 if(signed&&['GET','HEAD'].includes(request.method)){
  const identity=await verifySignedMediaUrl(env,url)
  if(!identity)return json({ok:false,error:'Expired or invalid media link.'},403)
  return serveObject(env.MEDIA,videoKey(new CloudStore(env,identity.owner),identity.projectId),request)
 }
 if(!url.pathname.startsWith('/api/')){
  try{await authenticate(request,env)}catch{return new Response('Synapse AI is private. Sign in through Cloudflare Access, then reload the application.',{status:403,headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})}
  return env.ASSETS.fetch(request as any) as unknown as Promise<Response>
 }
 let owner:string
 try{owner=await authenticate(request,env)}catch(e){
  const code=e instanceof Error&&'code' in e?String(e.code):''
  if(code==='ERR_JWKS_TIMEOUT'||e instanceof TypeError){
   console.warn('Cloudflare Access key verification unavailable',code||'transport')
   return json({ok:false,error:'Synapse could not reach Cloudflare Access to verify your session. Refresh in a moment.'},503)
  }
  return json({ok:false,error:'Sign in through Cloudflare Access, then reload Synapse.'},401)
 }
 if(!env.DB||!env.MEDIA)return json({ok:false,error:'Bind the Synapse D1 database and private R2 bucket, then apply the database migrations.'},503)
 const store=new CloudStore(env,owner)
 if(['GET','HEAD'].includes(request.method)&&(/^\/api\/(phase2|voiceover|video)(\/|$)/.test(url.pathname))){
  try{
   if(request.method==='GET'&&url.pathname==='/api/video/kling/readiness')return json({ok:true,value:await klingPackReadiness(store)})
   if(request.method==='GET'&&url.pathname==='/api/video/avatar/readiness')return json({ok:true,value:await avatarReadiness(store)})
   if(request.method==='GET'&&url.pathname==='/api/phase2')return json({ok:true,value:await phase2State(store,url.searchParams.get('projectId')||'')})
   const status=url.pathname.match(/^\/api\/(voiceover|video)\/status\/([a-f0-9-]{36})$/)
   if(status&&request.method==='GET')return json({ok:true,value:status[1]==='video'?await handleVideoStatusRoute(status[2],store):await advancePhase2(store,'voice',status[2])})
   const media=url.pathname.match(/^\/api\/(voiceover|video)\/([a-f0-9-]{36})\/(audio|final|motion)$/)
   if(media){
    const record=await phase2Service(store).repo.get<any>(media[1]==='voiceover'?'voiceover_generations':'video_jobs',media[2])
    const key=media[3]==='audio'&&media[1]==='voiceover'?record.audioKey:media[3]==='final'&&record.status==='completed'?record.finalKey:media[3]==='motion'?record.motionKey:null
    if(!key||record.mock)return json({ok:false,error:'No saved media is available for this generation.'},404)
    return serveObject(env.MEDIA,key,request)
   }
   return json({ok:false,error:'Unknown API route.'},404)
  }catch(e){return json({ok:false,error:e instanceof PipelineError?e.message:'Generation storage is unavailable. Check the Phase 2A migration and refresh status.'},e instanceof PipelineError?e.status:503)}
 }
 if(['GET','HEAD'].includes(request.method)){
  if(request.method==='GET'&&url.pathname==='/api/thinker/connection'){const result=await diagnoseOpenAI(env);await store.put('provider_diagnostics',result);return json({ok:true,value:result})}
  if(request.method==='GET'&&url.pathname==='/api/phase1')return json({ok:true,value:await phase1State(store)})
  const asset=url.pathname.match(/^\/api\/assets\/([a-f0-9-]{36})$/)
  if(asset){const saved=await store.get('assets',asset[1]);if(!saved)return json({ok:false,error:'Asset unavailable in this workspace.'},404);return serveObject(env.MEDIA,store.key(saved.id),request)}
  const video=url.pathname.match(/^\/api\/ugc\/([a-f0-9-]{36})\/video$/)
  if(video){
   const project=await store.get('ugc',video[1]),jobs=await store.jobs('video'),latest=jobs.filter(j=>j.projectId===video[1]).at(-1)
   if(!project?.videoPath||!project.videoFingerprint||latest?.state!=='ready'||latest.id!==project.videoFingerprint)return json({ok:false,error:'No current completed video is available. Check the latest generation job.'},404)
   return serveObject(env.MEDIA,videoKey(store,video[1]),request)
  }
  return json({ok:false,error:'Unknown API route.'},404)
 }
 const mutations=['/api/command','/api/phase1/projects','/api/phase1/prompt','/api/thinker','/api/images/generate','/api/voiceover','/api/video/generate','/api/video/finish']
 if(request.method!=='POST'||!mutations.includes(url.pathname))return json({ok:false,error:'Unknown API route.'},404)
 if(request.headers.get('Origin')!==url.origin||request.headers.get('X-Synapse-Web')!=='1')return json({ok:false,error:'Use Synapse from the same signed-in browser origin.'},403)
 if(!request.headers.get('Content-Type')?.startsWith('application/json'))return json({ok:false,error:'Send a JSON application request.'},415)
 try{
  const body=await readJson(request)
  if(url.pathname==='/api/video/finish'){
   const job=await handleVideoFinishRoute(body,store)
   if(ctx)ctx.waitUntil(advancePhase2(store,'video',job.id).catch(()=>{}))
   return json({ok:true,value:job},202)
  }
  if(url.pathname==='/api/voiceover'||url.pathname==='/api/video/generate'){
   const type=url.pathname==='/api/voiceover'?'voice':'video',payload={...body,...(request.headers.get('Idempotency-Key')?{requestId:request.headers.get('Idempotency-Key')}:{})}
   const job=type==='voice'?await handleVoiceoverRoute(payload,store):await handleVideoGenerationRoute(payload,store)
   if(ctx)ctx.waitUntil(advancePhase2(store,type,job.id).catch(()=>{}))
   return json({ok:true,value:job},202)
  }
  if(url.pathname==='/api/phase1/projects')return json({ok:true,value:await saveProject(store,body)})
  if(url.pathname==='/api/phase1/prompt')return json({ok:true,value:await savePrompt(store,body)})
  if(url.pathname==='/api/thinker'&&!(body?.requestId&&body?.brief))return handleThinkerRoute(body,{model:phase1Models(env).thinker,secret:env.OPENAI_API_KEY,openai:{responses:{create:async payload=>openaiRequest(env,'responses',await resolveThinkerReferences(store,payload,url.origin))}}})
  if(url.pathname==='/api/thinker')return json({ok:true,value:await startThinker(store,body)},202)
  if(url.pathname==='/api/images/generate')return json({ok:true,value:await startImage(store,body)},202)
  if(typeof body?.command!=='string'||body.command.length>80)throw Error('Invalid studio command.')
  return json({ok:true,value:await command(store,body.command,body.args,url.origin)})
 }catch(e){return json({ok:false,error:e instanceof Error?(e.name==='ZodError'?'Check the required fields, allowed sizes and selected project.':e.message.replaceAll(env.OPENAI_API_KEY||'__absent_secret__','[redacted]').replace(/sk-[A-Za-z0-9_-]+/g,'[redacted]').slice(0,1800)):'This request failed. Refresh and retry.'},e instanceof PipelineError?e.status:400)}
}
export default {
 async fetch(request:Request,env:Env,ctx:ExecutionContext){try{return await handle(request,env,ctx)}catch{return json({ok:false,error:'Cloudflare storage or provider status is unavailable. Retry shortly; check D1 migrations, R2 bindings and Worker logs.'},503)}},
 async scheduled(_event:ScheduledController,env:Env,ctx:ExecutionContext){
  ctx.waitUntil(scheduledPhase2(env))
  // Provider jobs run remotely. Cron advances one persisted task, never a local process.
  ctx.waitUntil(scheduled(env,env.SYNAPSE_PUBLIC_ORIGIN||'https://synapse-ai.invalid'))
 }
}

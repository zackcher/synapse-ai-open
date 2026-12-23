import {afterEach,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest'
import initSqlJs from 'sql.js'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {d1,bucket} from './helpers/phase2-storage'
import {CloudStore} from '../cloudflare/native/store'
import {Phase2Store,startVideo,advancePhase2,phase2MediaResult,avatarReadiness,finishSavedAvatar} from '../cloudflare/native/phase2'
import {mp3PlaybackDuration} from '../src/domain/providers/elevenlabs/mp3-playback'
import {mp3Duration} from '../src/domain/providers/elevenlabs/elevenlabs.utils'
import {bytesBase64} from '../src/domain/video/video-pipeline.service'
import {parseKlingStatus} from '../src/domain/providers/kling/kling.provider'
import {VideoInput,handleVideoGenerationRoute} from '../src/server/routes/video-generation'
import {EMPTY_PHASE1_BRIEF} from '../src/shared/phase1'
import {AVATAR_PERFORMANCE_PROMPT,type VideoJob,type VoiceGeneration} from '../src/shared/phase2'
let SQL:Awaited<ReturnType<typeof initSqlJs>>
beforeAll(async()=>{SQL=await initSqlJs({locateFile:()=>resolve('node_modules/sql.js/dist/sql-wasm.wasm')})})
beforeEach(()=>{vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Unexpected provider call'))})
afterEach(()=>vi.restoreAllMocks())
const audio=new Uint8Array(readFileSync('tests/fixtures/phase2-voice.mp3'))
// Synthetic PNG header; all provider requests are intercepted.
const frame=new Uint8Array(33);frame.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]);new DataView(frame.buffer).setUint32(16,720);new DataView(frame.buffer).setUint32(20,1280)
const measured=mp3Duration(audio)
async function fixture(enabled=true,mock=false){
 const db=new SQL.Database();for(const file of ['0002_worker_native','0003_phase1','0004_phase2a','0005_phase2_media'])db.run(readFileSync('cloudflare/migrations/'+file+'.sql','utf8'))
 const MEDIA=bucket(),env:any={DB:d1(db),MEDIA,USE_MOCK_ETAPE_2:String(mock),SYNAPSE_KLING_AVATAR_ENABLED:String(enabled),SYNAPSE_KLING_LEGACY_ENABLED:'true',SYNAPSE_KLING_LEGACY_CONFIRMED_AT:'2025-01-01T00:00:00Z',SYNAPSE_KLING_MODEL:'kling-4.0-flash',KLING_API_KEY:'test-key',ELEVENLABS_API_KEY:'test-voice',KLING_BASE_URL:'https://api-singapore.klingai.com'}
 const owner='alice',store=new CloudStore(env,owner),repo=new Phase2Store(store),projectId=crypto.randomUUID(),imageId=crypto.randomUUID(),assetId=crypto.randomUUID(),voiceId=crypto.randomUUID()
 await store.put('phase1_projects',{id:projectId,brief:{...EMPTY_PHASE1_BRIEF,duration:10,format:'story',language:'en'},latestThinkerId:'approved'})
 const image={id:imageId,projectId,type:'image',status:'ready',assetId,brief:{...EMPTY_PHASE1_BRIEF,format:'story'}}
 db.run('INSERT INTO synapse_generations(owner,id,project_id,type,status,thinker_model,image_model,original_input,prompt,value,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[owner,imageId,projectId,'image','ready','mock','mock','{}','test',JSON.stringify(image),'now','now'])
 const voice:VoiceGeneration={id:voiceId,owner,projectId,requestId:crypto.randomUUID(),fingerprint:'voice',revision:0,leaseUntil:0,createdAt:'2026-11-04T10:00:00Z',updatedAt:'2026-11-04T10:00:00Z',mock,error:null,status:'completed',script:'This is a saved recording with a pause.',language:'en',targetDuration:10,durationSeconds:measured,wordTimestamps:[{word:'before',start:.1,end:1.2},{word:'after',start:2,end:4.5}],audioKey:owner+'/projects/'+projectId+'/voice/'+voiceId+'.mp3',model:'fixture'}
 await repo.insert('voiceover_generations',voice);await MEDIA.put(voice.audioKey!,audio);await MEDIA.put(store.key(assetId),frame)
 const input={projectId,imageGenerationId:imageId,voiceoverGenerationId:voiceId,route:'avatar' as const,requestId:crypto.randomUUID()}
 return {db,env,store,repo,MEDIA,voice,input,assetId}
}
function task(id:string,status='submitted'){return {code:0,data:{task_id:id,task_status:status,...(status==='succeed'?{final_unit_deduction:'2.144',final_balance_deduction:{quota:'0.30016',list_price:'0.30016'},task_result:{videos:[{id:'avatar-video',url:'https://p1-kling.klingai.com/avatar-final.mp4'}]}}:{})}}}
const avatarPack={
 resource_pack_name:'Fixture Video General',
 resource_pack_tier:'general',
 resource_pack_applicable_models:'All video models except Kling 4.0 and Kling 4.0 Flash',
 status:'online',
 remaining_quantity:12,
 total_quantity:64,
}
function provider(options:{timeout?:boolean;rejected?:boolean;pollTimeout?:boolean;failed?:boolean;creditRejected?:boolean;accountOffline?:boolean;pack?:Partial<typeof avatarPack>}={}){
 const calls:{url:string;method:string;body:any}[]=[];let polls=0
 vi.spyOn(globalThis,'fetch').mockImplementation(async (url,init)=>{
  const u=String(url),method=init?.method||'GET',body=init?.body?JSON.parse(String(init.body)):null;calls.push({url:u,method,body})
  if(new URL(u).pathname==='/account/costs'&&method==='GET'){
   if(options.accountOffline)throw Error('Account check unavailable')
   return Response.json({code:0,data:{resource_pack_subscribe_infos:[{...avatarPack,...options.pack}]}})
  }
  if(u.endsWith('/avatar/image2video')&&method==='POST'){if(options.timeout)throw new DOMException('timed out','TimeoutError');if(options.rejected)return Response.json({code:400,message:'unsupported account'},{status:403});if(options.creditRejected)return Response.json({code:1102,message:'Account balance not enough'},{status:429});return Response.json(task('avatar-task'))}
  if(u.includes('/avatar/image2video/')&&method==='GET'){if(options.pollTimeout&&++polls===1)throw Error('temporary');return Response.json(task('avatar-task',options.failed?'failed':'succeed'))}
  if(u.includes('avatar-final.mp4')){const bytes=readFileSync('tests/fixtures/phase2-final.mp4');return new Response(bytes,{headers:{'Content-Type':'video/mp4','Content-Length':String(bytes.length)}})}
  throw Error('Unexpected provider call '+u)
 });return calls
}
async function tick(f:Awaited<ReturnType<typeof fixture>>,id:string){f.db.run("UPDATE video_jobs SET value=json_set(value,'$.leaseUntil',0,'$.nextPoll',0) WHERE id=?",[id]);await Promise.all(Array.from({length:5},()=>advancePhase2(f.store,'video',id)));return f.repo.get<VideoJob>('video_jobs',id)}
describe('Kling Avatar routing with no live calls',()=>{
 it('is off by default, rejects Avatar before outbound calls, and leaves legacy selection available',async()=>{const f=await fixture(false);const fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('network forbidden'));await expect(startVideo(f.store,f.input)).rejects.toThrow(/disabled/);const old=await startVideo(f.store,{...f.input,route:'legacy_lipsync'});expect(old.route).toBe('legacy_lipsync');expect(fetch).not.toHaveBeenCalled()})
 it('sends the exact saved recording and image in one documented request with no trim, gain or invented duration parameter',async()=>{const f=await fixture();const calls=provider();const job=await startVideo(f.store,f.input);expect(job.duration).toBe(mp3PlaybackDuration(audio));await tick(f,job.id);const post=calls.find(c=>c.method==='POST')!;expect(post.body).toEqual({image:bytesBase64(frame),sound_file:bytesBase64(audio),prompt:AVATAR_PERFORMANCE_PROMPT+' Additional direction: '+job.motionPrompt,mode:'std',external_task_id:job.id+'-avatar'});expect(f.MEDIA.objects.get(f.voice.audioKey!)!.bytes).toEqual(audio)})
 it.each([
  {pack:{resource_pack_tier:'flagship',resource_pack_applicable_models:'Available only for Kling 4.0 and Kling 4.0 Flash'}},
  {pack:{resource_pack_applicable_models:'All video models except Avatar'}},
  {pack:{status:'expired',resource_pack_applicable_models:'Avatar'}},
  {pack:{remaining_quantity:1,resource_pack_applicable_models:'Avatar'}},
  {accountOffline:true},
 ] as const)('requires a manual approval when the read-only report is inconclusive (%j)',async options=>{
  const f=await fixture(),calls=provider(options)
  const input={...f.input,expectedEndpoint:'/v1/videos/avatar/image2video'}
  await expect(startVideo(f.store,input)).rejects.toMatchObject({
   status:409,message:expect.stringContaining('Avatar credit eligibility is unverified'),
  })
  expect(calls.map(c=>[c.method,new URL(c.url).pathname])).toEqual([['GET','/account/costs']])
  expect(await f.repo.list('video_jobs',f.input.projectId)).toHaveLength(0)
  const approved={...input,avatarAttemptApproved:true as const}
  const job=await startVideo(f.store,approved)
  expect(job.route).toBe('avatar')
  expect((await startVideo(f.store,approved)).id).toBe(job.id)
  await tick(f,job.id)
  expect(calls.filter(c=>c.method==='POST').map(c=>new URL(c.url).pathname)).toEqual(['/v1/videos/avatar/image2video'])
 }) 
 it('allows a fresh manual request after a recorded 1102 and never replays the old attempt',async()=>{
  const f=await fixture(),denied=provider({creditRejected:true,pack:{remaining_quantity:0}})
  const input={...f.input,expectedEndpoint:'/v1/videos/avatar/image2video',avatarAttemptApproved:true as const}
  const original=await startVideo(f.store,input)
  const failed=await tick(f,original.id)
  expect(failed).toMatchObject({status:'failed',error:expect.stringContaining('HTTP 429 (1102)')})
  expect((await startVideo(f.store,input)).id).toBe(original.id)
  await tick(f,original.id)
  expect(denied.filter(c=>c.method==='POST')).toHaveLength(1)
  const updated=provider()
  const next=await startVideo(f.store,{...input,avatarAttemptApproved:undefined,requestId:crypto.randomUUID()})
  expect(next.id).not.toBe(original.id)
  expect(updated.map(c=>[c.method,new URL(c.url).pathname])).toEqual([['GET','/account/costs']])
  await tick(f,next.id)
  expect(updated.filter(c=>c.method==='POST').map(c=>new URL(c.url).pathname)).toEqual(['/v1/videos/avatar/image2video'])
 })
 it('does not substitute OpenAI audio or a second generation for the saved recording',async()=>{
  const f=await fixture(),calls=provider()
  await f.repo.compareAndSwap('voiceover_generations',f.voice,{...f.voice,revision:1,provider:'openai'})
  await expect(startVideo(f.store,f.input)).rejects.toThrow('Choose the saved ElevenLabs recording')
  expect(calls).toHaveLength(0)
 })
 it('stops a queued Avatar request when workspace generation is turned off',async()=>{
  const f=await fixture(),calls=provider(),job=await startVideo(f.store,f.input)
  f.env.SYNAPSE_ENABLE_GENERATION='false'
  const blocked=await tick(f,job.id)
  expect(blocked).toMatchObject({status:'failed',error:expect.stringContaining('Generation is disabled')})
  expect(calls.map(c=>c.method)).toEqual(['GET'])
 })
 it('rejects manual duration conflicts before any submission',async()=>{const f=await fixture();const fetch=vi.spyOn(globalThis,'fetch');await expect(startVideo(f.store,{...f.input,duration:10})).rejects.toThrow(/exact recorded audio length/);expect(fetch).not.toHaveBeenCalled()})
 it('rejects saved duration conflicts and out-of-range timestamps',async()=>{const f=await fixture();await f.repo.compareAndSwap('voiceover_generations',f.voice,{...f.voice,revision:1,durationSeconds:12});await expect(startVideo(f.store,f.input)).rejects.toThrow(/conflicts/);await f.repo.compareAndSwap('voiceover_generations',{...f.voice,revision:1},{...f.voice,revision:2,wordTimestamps:[{word:'bad',start:0,end:measured+1}]});await expect(startVideo(f.store,f.input)).rejects.toThrow(/timestamps/)} )
 it('reuses an active job across duplicate request IDs and concurrent polling; persists only its Avatar result',async()=>{const f=await fixture(),calls=provider();const one=await startVideo(f.store,f.input);const two=await startVideo(f.store,{...f.input,requestId:crypto.randomUUID()});expect(two.id).toBe(one.id);const submitted=await tick(f,one.id);expect(submitted.avatarTaskId).toBe('avatar-task');await tick(f,one.id);const done=await tick(f,one.id);expect(done.status).toBe('completed');expect(done.artifactProviderTaskId).toBe('avatar-task');expect(done.providerBilling).toEqual({final_unit_deduction:'2.144',final_balance_deduction:{quota:'0.30016',list_price:'0.30016'}});expect(done.finalKey).toContain('/final/'+one.id+'.mp4');expect(done.motionKey).toBeUndefined();expect(done.lipTaskId).toBeUndefined();expect(f.MEDIA.objects.get(done.finalKey!)!.bytes).toEqual(new Uint8Array(readFileSync('tests/fixtures/phase2-final.mp4')));expect(phase2MediaResult(done).finalUrl).toBe('/api/video/'+one.id+'/final');await tick(f,one.id);expect(calls.filter(c=>c.method==='POST')).toHaveLength(1)})
 it('reconciles an ambiguous POST timeout using the persisted external ID and GET only',async()=>{const f=await fixture(),calls=provider({timeout:true});const job=await startVideo(f.store,f.input);let saved=await tick(f,job.id);expect(saved.status).toBe('generating_motion');expect(saved.avatarAttemptedAt).toBeTruthy();saved=await tick(f,job.id);expect(calls.some(c=>c.url.endsWith(job.id+'-avatar')&&c.method==='GET')).toBe(true);expect(saved.avatarTaskId).toBe('avatar-task');saved=await tick(f,job.id);expect(saved.status).toBe('completed');expect(calls.filter(c=>c.method==='POST')).toHaveLength(1)})
 it('survives a transient polling timeout without resubmitting or falling back',async()=>{const f=await fixture(),calls=provider({pollTimeout:true});const job=await startVideo(f.store,f.input);await tick(f,job.id);expect((await tick(f,job.id)).status).toBe('generating_motion');await tick(f,job.id);expect((await tick(f,job.id)).status).toBe('completed');expect(calls.filter(c=>c.method==='POST')).toHaveLength(1)})
 it.each([{rejected:true},{failed:true}])('keeps a rejected/failed request terminal with no fallback (%j)',async options=>{const f=await fixture(),calls=provider(options);const job=await startVideo(f.store,f.input);await tick(f,job.id);const failed=await tick(f,job.id);expect(failed.status).toBe('failed');expect(failed.finalUrl).toBeUndefined();await tick(f,job.id);expect(calls.filter(c=>c.method==='POST')).toHaveLength(1)})
 it('detects changed audio after queueing before buying a task',async()=>{const f=await fixture(),calls=provider();const job=await startVideo(f.store,f.input);const changed=audio.slice();changed[changed.length-1]^=1;await f.MEDIA.put(f.voice.audioKey!,changed);expect((await tick(f,job.id)).status).toBe('failed');expect(calls.map(c=>c.method)).toEqual(['GET'])})
 it('keeps mocks completely offline even with configured credentials',async()=>{const f=await fixture(true,true),fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('No network'));const job=await startVideo(f.store,f.input);for(let i=0;i<4;i++)await tick(f,job.id);expect((await f.repo.get<VideoJob>('video_jobs',job.id)).status).toBe('completed');await avatarReadiness(f.store);expect(fetch).not.toHaveBeenCalled()})
 it('allows B-roll without a voice, and does not silently select Avatar',async()=>{const f=await fixture();const job=await startVideo(f.store,{...f.input,route:'broll',voiceoverGenerationId:undefined,duration:5});expect(job.route).toBe('broll');expect(job.voiceoverGenerationId).toBe('');expect(VideoInput.parse({...f.input,route:'broll',voiceoverGenerationId:undefined})).not.toHaveProperty('duration')})
 it('keeps another owner from reading or starting the job',async()=>{const f=await fixture();provider();const job=await startVideo(f.store,f.input);const other=new CloudStore(f.env,'bob');await expect(new Phase2Store(other).get('video_jobs',job.id)).rejects.toThrow(/unavailable/);await expect(startVideo(other,f.input)).rejects.toThrow(/account/)})
 it('stops queued submissions when the flag is disabled, but resumes existing paid task polling',async()=>{const f=await fixture(),calls=provider();const job=await startVideo(f.store,f.input);f.env.SYNAPSE_KLING_AVATAR_ENABLED='false';await tick(f,job.id);expect(calls.map(c=>c.method)).toEqual(['GET']);f.env.SYNAPSE_KLING_AVATAR_ENABLED='true';await tick(f,job.id);f.env.SYNAPSE_KLING_AVATAR_ENABLED='false';await tick(f,job.id);expect((await tick(f,job.id)).status).toBe('completed');expect(calls.filter(c=>c.method==='POST')).toHaveLength(1)})
})

describe('Avatar contract and artifact safeguards',()=>{
 it('measures gapless playback without modifying audio bytes',()=>{expect(mp3PlaybackDuration(audio)).toBeCloseTo(5,6);expect(mp3Duration(audio)).toBeGreaterThan(5);expect(()=>mp3PlaybackDuration(new Uint8Array(8))).toThrow()})
 it('rejects an unsupported reference image before submission',async()=>{const f=await fixture(),fetch=vi.spyOn(globalThis,'fetch');await f.MEDIA.put(f.store.key(f.assetId),new Uint8Array([1,2,3]));await expect(startVideo(f.store,f.input)).rejects.toThrow(/valid PNG/);expect(fetch).not.toHaveBeenCalled()})
 it('does not select a completed response for a different provider task',async()=>{const f=await fixture(),calls=provider();const job=await startVideo(f.store,f.input);await tick(f,job.id);vi.mocked(fetch).mockImplementationOnce(async()=>Response.json(task('wrong-task','succeed')));const failed=await tick(f,job.id);expect(failed.status).toBe('failed');expect(failed.finalKey).toBeUndefined();expect(failed.error).toMatch(/different task ID/);expect(calls.filter(c=>c.method==='POST')).toHaveLength(1)})
 it('checks account query support with GET only, without claiming creation entitlement',async()=>{const f=await fixture(false);const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({code:0,data:[]}));expect(await avatarReadiness(f.store)).toEqual({enabled:false,configured:true,queryAccessible:true,submissionEntitlement:'unverified'});expect(fetch).toHaveBeenCalledTimes(1);expect(String(fetch.mock.calls[0][0])).toContain('/avatar/image2video?pageNum=1&pageSize=1');expect(fetch.mock.calls[0][1]?.method).toBe('GET')})
 it('finishes silent B-roll from motion only, never submitting face or lip-sync tasks',async()=>{const f=await fixture(),calls:string[]=[];vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{calls.push(String(url));if(init?.method==='POST')return Response.json({code:0,data:{id:'motion',status:'submitted'}});if(String(url).endsWith('/tasks?task_ids=motion'))return Response.json({code:0,data:[{id:'motion',status:'succeeded',outputs:[{type:'video',id:'output',url:'https://p1-kling.klingai.com/flash.mp4'}]}]});const bytes=readFileSync('tests/fixtures/phase2-motion.mp4');return new Response(bytes,{headers:{'Content-Type':'video/mp4','Content-Length':String(bytes.length)}})});const job=await startVideo(f.store,{...f.input,route:'broll',voiceoverGenerationId:undefined,duration:5});await tick(f,job.id);await tick(f,job.id);const done=await tick(f,job.id);expect(done.status).toBe('completed');expect(done.finalKey).toContain('/video/final/');expect(done.artifactProviderTaskId).toBe('motion');expect(calls.some(u=>/lip-sync|identify-face|avatar/.test(new URL(u).pathname)&&!u.endsWith('avatar-final.mp4'))).toBe(false)})
})

it('preserves documented numeric billing values without inventing missing charges',()=>{const response=task('one','submitted');expect(parseKlingStatus(response).providerBilling).toBeUndefined();Object.assign(response.data,{final_unit_deduction:'0',final_balance_deduction:{quota:'unavailable',list_price:'-1'}});expect(parseKlingStatus(response).providerBilling).toEqual({final_unit_deduction:'0'})})


describe('Avatar default and storage-only finishing',()=>{
 it('requires a route and endpoint before the server can create a video job',async()=>{
  const f=await fixture(),calls=provider()
  expect(()=>handleVideoGenerationRoute({...f.input,route:undefined},f.store)).toThrow(/review the Video method/i)
  expect(()=>handleVideoGenerationRoute({...f.input,expectedEndpoint:'/omni-video/kling-4.0'},f.store)).toThrow(/review the Video method/i)
  expect(()=>handleVideoGenerationRoute({...f.input,voiceoverGenerationId:undefined,expectedEndpoint:'/v1/videos/avatar/image2video'},f.store)).toThrow(/retired/)
  expect(calls).toHaveLength(0)
 })
 async function savedFailure(){
  const f=await fixture();provider();const job=await startVideo(f.store,f.input)
  vi.mocked(fetch).mockClear()
  const failed:VideoJob={...job,status:'failed',revision:job.revision+1,avatarTaskId:'saved-task',avatarAttemptedAt:'2026-11-08T00:00:00Z',error:'Kling returned 7.20s; the requested video is 5s (±0.30s).'}
  await f.repo.compareAndSwap('video_jobs',job,failed)
  const rawKey=f.store.owner+'/projects/'+job.projectId+'/video/final/'+job.id+'.mp4',bytes=new Uint8Array(readFileSync('tests/fixtures/phase2-final.mp4'))
  await f.MEDIA.put(rawKey,bytes)
  return {...f,failed,rawKey,bytes}
 }
 it('finishes the existing paid output once with no provider calls, even with Avatar disabled',async()=>{
  const f=await savedFailure(),fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('provider forbidden'));f.env.SYNAPSE_KLING_AVATAR_ENABLED='false'
  const attempts=await Promise.allSettled(Array.from({length:5},()=>finishSavedAvatar(f.store,f.failed.id)))
  expect(attempts.some(r=>r.status==='fulfilled')).toBe(true)
  const done=await tick(f,f.failed.id)
  expect(done.status).toBe('completed');expect(done.avatarTaskId).toBe('saved-task');expect(done.artifactProviderTaskId).toBe('saved-task')
  expect(done.videoFinishing?.audioDuration).toBeCloseTo(5,1)
  expect(f.MEDIA.objects.get(done.providerSourceKey!)!.bytes).toEqual(f.bytes)
  expect(done.finalKey).toBe(f.rawKey);expect(done.finalUrl).toBe('/api/video/'+done.id+'/final')
  expect((await finishSavedAvatar(f.store,done.id)).id).toBe(done.id)
  expect(fetch).not.toHaveBeenCalled()
 })
 it('recovers a source upload whose D1 result update was interrupted',async()=>{
  const f=await savedFailure(),fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('provider forbidden'))
  const sourceKey=f.rawKey.replace('/final/','/provider/');await f.MEDIA.put(sourceKey,f.bytes);await f.MEDIA.delete(f.rawKey)
  const failed={...f.failed,error:'Storage response interrupted.',providerSourceAttemptedAt:'2026-11-08T00:00:01Z',revision:f.failed.revision+1}
  await f.repo.compareAndSwap('video_jobs',f.failed,failed)
  await finishSavedAvatar(f.store,failed.id);expect((await tick(f,failed.id)).status).toBe('completed');expect(fetch).not.toHaveBeenCalled()
 })
 it('rejects missing provider files and keeps recovery retryable without a stale lease',async()=>{
  const f=await savedFailure(),fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('provider forbidden'));await f.MEDIA.delete(f.rawKey)
  await expect(finishSavedAvatar(f.store,f.failed.id)).rejects.toThrow(/No saved Avatar MP4/)
  const still=await f.repo.get<VideoJob>('video_jobs',f.failed.id);expect(still.status).toBe('failed');expect(still.leaseUntil).toBe(0);expect(fetch).not.toHaveBeenCalled()
 })
 it('blocks cross-owner recovery and waits for another active video',async()=>{
  const f=await savedFailure(),fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('provider forbidden'))
  await expect(finishSavedAvatar(new CloudStore(f.env,'bob'),f.failed.id)).rejects.toThrow(/account/)
  await startVideo(f.store,{...f.input,route:'legacy_lipsync',requestId:crypto.randomUUID()})
  await expect(finishSavedAvatar(f.store,f.failed.id)).rejects.toThrow(/Another video is still running/)
  expect(fetch).not.toHaveBeenCalled()
 })
 it('does not finish a file attributed to a different task or different voice',async()=>{
  const f=await savedFailure(),fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('provider forbidden'))
  const bad={...f.failed,providerSourceTaskId:'different-task',revision:f.failed.revision+1};await f.repo.compareAndSwap('video_jobs',f.failed,bad)
  await expect(finishSavedAvatar(f.store,bad.id)).rejects.toThrow(/provider task does not match/)
  await f.repo.compareAndSwap('video_jobs',bad,{...f.failed,revision:bad.revision+1});await finishSavedAvatar(f.store,bad.id)
  const changed=audio.slice();changed[changed.length-1]^=1;await f.MEDIA.put(f.voice.audioKey!,changed)
  const result=await tick(f,bad.id);expect(result.status).toBe('failed');expect(result.finalUrl).toBeUndefined();expect(fetch).not.toHaveBeenCalled()
 })
})


describe('Kling 4.0 footage with official Kling recording-driven lip-sync',()=>{
 async function setup(mock=false){
  const f=await fixture(true,mock)
  f.env.SYNAPSE_KLING_MODEL='kling-4.0'
  const input={...f.input,route:'kling_lipsync',lipSyncApproved:true,motionModel:'kling-4.0',expectedEndpoint:'/image-to-video/kling-4.0'}
  return {f,input}
 }
 it('checks that footage and lip sync are funded before any paid step',async()=>{
  const {f,input}=await setup()
  expect(()=>handleVideoGenerationRoute({...input,lipSyncApproved:undefined},f.store)).toThrow(/approve/)
  expect(globalThis.fetch).not.toHaveBeenCalled()
  const calls=provider({pack:{resource_pack_tier:'flagship',resource_pack_applicable_models:'Only Kling 4.0 and Kling 4.0 Flash'}})
  await expect(handleVideoGenerationRoute(input,f.store)).rejects.toThrow(/credit coverage for face recognition and Lip Sync/)
  expect(calls.map(c=>c.method)).toEqual(['GET'])
  expect(await f.repo.list('video_jobs',f.input.projectId)).toHaveLength(0)
 })
 it('queues one manual attempt with the displayed estimate when only lip-sync coverage is unknown',async()=>{
  const {f,input}=await setup()
  const calls=provider({pack:{resource_pack_tier:'flagship',resource_pack_applicable_models:'Only Kling 4.0 and Kling 4.0 Flash'}})
  await expect(handleVideoGenerationRoute({...input,unverifiedLipSyncEstimate:0.55},f.store)).rejects.toThrow(/cost increased/)
  const approved={...input,unverifiedLipSyncEstimate:5.55}
  const job=await handleVideoGenerationRoute(approved,f.store)
  expect(job).toMatchObject({route:'kling_lipsync',status:'queued',voiceoverGenerationId:f.voice.id})
  expect((await handleVideoGenerationRoute(approved,f.store)).id).toBe(job.id)
  expect(await f.repo.list('video_jobs',f.input.projectId)).toHaveLength(1)
  expect(calls.every(c=>c.method==='GET')).toBe(true)
 })
 it.each(['insufficient motion','insufficient lip sync','lookup failed'])('keeps %s blocked even when a manual attempt was requested',async scenario=>{
  const {f,input}=await setup()
  const flagship={...avatarPack,resource_pack_tier:'flagship',resource_pack_applicable_models:'Kling 4.0',remaining_quantity:scenario==='insufficient motion'?1:20}
  vi.mocked(fetch).mockImplementation(async()=>{if(scenario==='lookup failed')throw Error('offline');return Response.json({code:0,data:{resource_pack_subscribe_infos:[flagship,{...avatarPack,remaining_quantity:0}]}})})
  await expect(handleVideoGenerationRoute({...input,unverifiedLipSyncEstimate:5.55},f.store)).rejects.toThrow(/requires about|below the estimated|could not be verified/)
  expect(await f.repo.list('video_jobs',f.input.projectId)).toHaveLength(0)
  expect(vi.mocked(fetch).mock.calls.every(([,init])=>init?.method==='GET')).toBe(true)
 })
 it('checks the original MP3 again before spending footage credits',async()=>{
  const {f,input}=await setup()
  vi.mocked(fetch).mockResolvedValue(Response.json({code:0,data:{resource_pack_subscribe_infos:[{...avatarPack,resource_pack_tier:'flagship',resource_pack_applicable_models:'Kling 4.0'},avatarPack]}}))
  const job=await handleVideoGenerationRoute(input,f.store)
  const changed=audio.slice();changed[changed.length-1]^=1;await f.MEDIA.put(f.voice.audioKey!,changed)
  expect((await tick(f,job.id)).status).toBe('failed')
  expect(vi.mocked(fetch).mock.calls.every(([,init])=>init?.method==='GET')).toBe(true)
 })
 it('runs simulation entirely offline',async()=>{
  const {f,input}=await setup(true)
  let job=await handleVideoGenerationRoute(input,f.store)
  for(let i=0;i<6;i++)job=await tick(f,job.id)
  expect(job.status).toBe('completed')
  expect(globalThis.fetch).not.toHaveBeenCalled()
 })
 it.each(['completed','wrong-task','timeout','silent-result'])('submits at most once per provider and validates the final artifact (%s)',async outcome=>{
  const {f,input}=await setup()
  const clip=new Uint8Array(readFileSync('tests/fixtures/phase2-motion.mp4'))
  const final=new Uint8Array(readFileSync('tests/fixtures/phase2-final.mp4'))
  const posts:string[]=[]
  vi.mocked(fetch).mockImplementation(async(raw,init)=>{
   const url=new URL(String(raw))
   if(init?.method==='POST')posts.push(url.pathname)
   expect(url.hostname.endsWith('klingai.com')).toBe(true)
   if(url.pathname==='/account/costs')return Response.json({code:0,data:{resource_pack_subscribe_infos:[{...avatarPack,resource_pack_tier:'flagship',resource_pack_applicable_models:'Only Kling 4.0 and Kling 4.0 Flash'},avatarPack]}})
   if(url.pathname==='/image-to-video/kling-4.0'){
    expect(JSON.parse(String(init?.body)).contents[0].text).toContain('Keep the mouth visible')
    expect(JSON.parse(String(init?.body)).contents[1].url).toBe(bytesBase64(frame))
    return Response.json({code:0,data:{id:'clip',status:'submitted'}})
   }
   if(url.pathname==='/tasks')return Response.json({code:0,data:[{id:'clip',status:'succeeded',outputs:[{type:'video',id:'source',url:'https://p1-kling.klingai.com/source.mp4'}]}]})
   if(url.pathname==='/v1/videos/identify-face'){
    expect(JSON.parse(String(init?.body))).toEqual({video_id:'source'})
    return Response.json({code:0,data:{session_id:'face-session',face_data:[{face_id:'presenter',start_time:0,end_time:5000}]}})
   }
   if(url.pathname==='/v1/videos/advanced-lip-sync'){
    const payload=JSON.parse(String(init?.body))
    expect(payload.session_id).toBe('face-session')
    expect(payload.face_choose).toEqual([{face_id:'presenter',sound_file:bytesBase64(audio),sound_start_time:0,sound_end_time:Math.floor(mp3PlaybackDuration(audio)*1000),sound_insert_time:0,sound_volume:1,original_audio_volume:0}])
    if(outcome==='timeout')throw new DOMException('timeout','TimeoutError')
    return Response.json(task('lip-task'))
   }
   if(outcome==='timeout'&&url.pathname.endsWith('-lip')&&init?.method==='GET')return Response.json(task('lip-task'))
   if(url.pathname==='/v1/videos/advanced-lip-sync/lip-task')return Response.json(task(outcome==='wrong-task'?'another-task':'lip-task','succeed'))
   const bytes=url.pathname==='/source.mp4'?clip:url.pathname==='/avatar-final.mp4'?(outcome==='silent-result'?clip:final):null
   if(bytes)return new Response(bytes,{headers:{'Content-Type':'video/mp4','Content-Length':String(bytes.length)}})
   throw Error('Unexpected request '+url.pathname)
  })
  let job=await handleVideoGenerationRoute(input,f.store)
  expect((await handleVideoGenerationRoute(input,f.store)).id).toBe(job.id)
  for(let i=0;i<8;i++)job=await tick(f,job.id)
  expect(posts).toEqual(['/image-to-video/kling-4.0','/v1/videos/identify-face','/v1/videos/advanced-lip-sync'])
  if(outcome==='completed'||outcome==='timeout'){
   expect(job.error).toBeNull()
   expect(job.status).toBe('completed')
   expect(job.artifactProviderTaskId).toBe('lip-task')
   expect(f.MEDIA.objects.get(job.finalKey!)!.bytes).toEqual(final)
  }else{
   expect(job.status).toBe('failed')
   expect(job.finalKey).toBeUndefined()
  }
  const next=await handleVideoGenerationRoute({...input,requestId:crypto.randomUUID()},f.store)
  expect(next).toMatchObject({sourceMotionJobId:job.id,motionKey:job.motionKey,status:'motion_ready'})
  expect(posts).toHaveLength(3)
 })
})

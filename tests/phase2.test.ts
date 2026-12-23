import { KLING_NATIVE_ENDPOINT, KLING_NATIVE_MODEL } from '../src/shared/kling-model'
import { finishSavedVideo } from '../cloudflare/native/phase2'
import { finishSilentMp4 } from '../cloudflare/native/silent-media'
import { mp4Metadata } from '../cloudflare/native/media'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import initSqlJs from 'sql.js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { d1, bucket } from './helpers/phase2-storage'
import { CloudStore } from '../cloudflare/native/store'
import type { Env } from '../cloudflare/native/types'
import { Phase2Store, startVoice, startVideo, advancePhase2, phase2State, scheduledPhase2 } from '../cloudflare/native/phase2'
import { alignmentToWords, attenuateMp3Gain, mp3Duration } from '../src/domain/providers/elevenlabs/elevenlabs.utils'
import { parseKlingStatus } from '../src/domain/providers/kling/kling.provider'
import { handle } from '../cloudflare/worker'
import { parseServerEnv } from '../src/config/env.schema'
import { EMPTY_PHASE1_BRIEF } from '../src/shared/phase1'
import { DEFAULT_MOTION_DIRECTION_PROMPT, DEFAULT_MOTION_NEGATIVE_PROMPT, type VoiceGeneration, type VideoJob } from '../src/shared/phase2'
vi.mock('jose',async original=>({...await original<typeof import('jose')>(),jwtVerify:vi.fn(async(token:string)=>({payload:{sub:token}}))}))
let SQL:Awaited<ReturnType<typeof initSqlJs>>
beforeAll(async()=>{SQL=await initSqlJs({locateFile:()=>resolve('node_modules/sql.js/dist/sql-wasm.wasm')})})
afterEach(()=>{vi.restoreAllMocks()})
function mp3(frames=190){const b=new Uint8Array(frames*417);for(let i=0;i<frames;i++)b.set([255,251,144,0],i*417);return b}
function alignment(text='Hello world.',duration=4.9){const characters=[...text];return {characters,character_start_times_seconds:characters.map((_,i)=>i*duration/characters.length),character_end_times_seconds:characters.map((_,i)=>(i+1)*duration/characters.length)}}
function task(id:string,status='submitted'){return {code:0,data:{task_id:id,task_status:status,...(status==='succeed'?{task_result:{videos:[{id:id+'-video',url:'https://p1-kling.klingai.com/'+id+'.mp4'}]}}:{})}}}
async function fixture(mock=false){
 const db=new SQL.Database();for(const file of ['0002_worker_native','0003_phase1','0004_phase2a','0005_phase2_media'])db.run(readFileSync('cloudflare/migrations/'+file+'.sql','utf8'))
 const MEDIA=bucket(),env={DB:d1(db),MEDIA,ASSETS:{fetch:vi.fn()},USE_MOCK_ETAPE_2:String(mock),OPENAI_API_KEY:'fixture-openai',THINKER_MODEL:'fixture-thinker',ELEVENLABS_API_KEY:'fixture-eleven',ELEVENLABS_DEFAULT_VOICE_ID:'fixture-voice',SYNAPSE_KLING_MODEL:'kling-4.0-flash',SYNAPSE_KLING_LEGACY_ENABLED:'true',SYNAPSE_KLING_LEGACY_CONFIRMED_AT:'2025-01-01T00:00:00Z',KLING_API_KEY:'fixture-kling',ACCESS_TEAM_DOMAIN:'team.cloudflareaccess.com',ACCESS_AUD:'aud'} as unknown as Env
 const owner=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('alice'))),v=>v.toString(16).padStart(2,'0')).join('')
 const store=new CloudStore(env,owner),repo=new Phase2Store(store),projectId=crypto.randomUUID(),imageId=crypto.randomUUID(),assetId=crypto.randomUUID(),thinkerId=crypto.randomUUID()
 const brief={...EMPTY_PHASE1_BRIEF,productName:'Budget planner',duration:5 as const,format:'story' as const}
 await store.put('projects',{id:projectId,name:'Test'})
 await store.put('phase1_projects',{id:projectId,brief,latestThinkerId:thinkerId})
 const image={id:imageId,projectId,type:'image',status:'ready',assetId,brief,thinkerOutput:{visual_track:{kling_motion_prompt:'Subtle natural movement.'}}}
 db.run('INSERT INTO synapse_generations(owner,id,project_id,type,status,thinker_model,image_model,original_input,prompt,value,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[owner,imageId,projectId,'image','ready','test','test','{}','prompt',JSON.stringify(image),'now','now'])
 await MEDIA.put(store.key(assetId),new Uint8Array([137,80,78,71]))
 return {db,MEDIA,env,store,repo,projectId,imageId,owner}
}
function mockTransport(options:{frames?:number;failMotion?:boolean;failLip?:boolean;badFace?:boolean;failDownload?:boolean}={}){
 const calls:{url:string;body:any;method:string}[]=[]
 const spy=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
  const url=String(input),method=init?.method||'GET',body=init?.body?JSON.parse(String(init.body)):null
  calls.push({url,body,method})
  expect(init?.redirect).toBe('manual')
  if(url==='https://api.openai.com/v1/responses')return Response.json({status:'completed',output_text:JSON.stringify({prompt:'Natural breathing and a soft blink; soft, subtle, understated mouth movements with a relaxed jaw. static shot with very subtle handheld iPhone micro-sway, natural autofocus, natural real-time speed, grounded human physics, candid UGC vibe.',negative_prompt:DEFAULT_MOTION_NEGATIVE_PROMPT,cfg_scale:0.45,mode:'pro'})})
  if(url.includes('elevenlabs.io'))return Response.json({audio_base64:Buffer.from(mp3(options.frames)).toString('base64'),alignment:alignment('Hello world.',options.frames===90?2:4.9)})
  if(url.endsWith('/image2video')){if(options.failMotion)throw Error('lost response');return Response.json(task('motion'))}
  if(url.endsWith('/image2video/motion'))return Response.json(task('motion','succeed'))
  if(url.endsWith('/identify-face'))return Response.json({code:0,data:{session_id:'face-session',face_data:options.badFace?[]:[{face_id:'0',start_time:0,end_time:5000}]}})
  if(url.endsWith('/advanced-lip-sync')){if(options.failLip)throw Error('lost response');return Response.json(task('lip'))}
  if(url.endsWith('/advanced-lip-sync/lip'))return Response.json(task('lip','succeed'))
  if(url.includes('p1-kling.klingai.com')){if(options.failDownload)throw Error('download failed');const bytes=readFileSync('tests/fixtures/phase2-'+(url.includes('/lip.mp4')?'final':'motion')+'.mp4');return new Response(bytes,{headers:{'Content-Type':'video/mp4','Content-Length':String(bytes.length)}})}
  throw Error('Unexpected outbound request: '+url)
 })
 return {calls,spy}
}
async function completeVoice(f:Awaited<ReturnType<typeof fixture>>){
 const job=await startVoice(f.store,{projectId:f.projectId,script:'Hello world.',language:'en',requestId:crypto.randomUUID()})
 return await advancePhase2(f.store,'voice',job.id) as VoiceGeneration
}
async function createVideo(f:Awaited<ReturnType<typeof fixture>>,voice:VoiceGeneration){
 return startVideo(f.store,{projectId:f.projectId,imageGenerationId:f.imageId,voiceoverGenerationId:voice.id,route:'legacy_lipsync',requestId:crypto.randomUUID()})
}
async function tick(f:Awaited<ReturnType<typeof fixture>>,id:string){
 f.db.run("UPDATE video_jobs SET value=json_set(value,'$.leaseUntil',0,'$.nextPoll',0) WHERE id=?",[id])
 return await advancePhase2(f.store,'video',id) as VideoJob
}
describe('ElevenLabs alignment',()=>{
 it('groups punctuation, whitespace and Arabic without losing timing',()=>{
  const words=alignmentToWords(alignment('Hi,  مرحبا\nالعالم!'))
  expect(words.map(v=>v.word)).toEqual(['Hi,','مرحبا','العالم!'])
  expect(words[1].start).toBeGreaterThan(words[0].end)
  expect(words.at(-1)!.end).toBeCloseTo(4.9)
 })
 it('rejects missing, reversed and nonfinite timestamps',()=>{
  expect(()=>alignmentToWords({characters:['a'],character_start_times_seconds:[],character_end_times_seconds:[]})).toThrow()
  expect(()=>alignmentToWords({characters:['a'],character_start_times_seconds:[1],character_end_times_seconds:[0]})).toThrow()
  expect(()=>alignmentToWords({characters:['a'],character_start_times_seconds:[NaN],character_end_times_seconds:[1]})).toThrow()
 })
 it('reads MP3 frame duration instead of just last word time',()=>{expect(mp3Duration(mp3())).toBeCloseTo(4.963,2);expect(()=>mp3Duration(new Uint8Array(10))).toThrow()})
 it('attenuates a separate Kling MP3 copy by about 6dB without changing the saved voice bytes or duration',()=>{const source=new Uint8Array(readFileSync('tests/fixtures/phase2-voice.mp3'));const before=source.slice(),lowered=attenuateMp3Gain(source);expect(lowered).not.toEqual(source);expect(source).toEqual(before);expect(mp3Duration(lowered)).toBeCloseTo(mp3Duration(source),5)})
})
describe('Kling parsing',()=>{
 it.each([['submitted','queued'],['processing','processing'],['succeed','completed'],['failed','failed']])('maps %s', (provider,app)=>expect(parseKlingStatus(task('test',provider)).status).toBe(app))
 it('rejects errors and unknown states',()=>{expect(()=>parseKlingStatus({code:400,data:{}})).toThrow();expect(()=>parseKlingStatus(task('x','unknown'))).toThrow();expect(()=>parseKlingStatus({code:0,data:{task_id:'x',task_status:'succeed'}})).toThrow()})
})
describe('durable Phase 2A pipeline',()=>{
 it('does not call providers on create; concurrent polling submits each paid task only once and persists final R2 media',async()=>{
  const f=await fixture(),{calls}=mockTransport(),requestId=crypto.randomUUID()
  const input={projectId:f.projectId,script:'Hello world.',language:'en' as const,requestId}
  const [one,two]=await Promise.all([startVoice(f.store,input),startVoice(f.store,input)])
  expect(one.id).toBe(two.id);expect(calls).toHaveLength(0)
  await Promise.all(Array.from({length:8},()=>advancePhase2(f.store,'voice',one.id)))
  const voice=await f.repo.get<VoiceGeneration>('voiceover_generations',one.id)
  expect(voice.status).toBe('completed');expect(voice.wordTimestamps).toHaveLength(2)
  expect(f.MEDIA.objects.has(voice.audioKey!)).toBe(true)
  const video=await createVideo(f,voice)
  for(let i=0;i<7;i++){f.db.run("UPDATE video_jobs SET value=json_set(value,'$.leaseUntil',0,'$.nextPoll',0) WHERE id=?",[video.id]);await Promise.all(Array.from({length:6},()=>advancePhase2(f.store,'video',video.id)))}
  const done=await f.repo.get<VideoJob>('video_jobs',video.id)
  expect(done.status).toBe('completed')
  expect(done.finalKey).toBe(f.owner+'/projects/'+f.projectId+'/video/final/'+video.id+'.mp4')
  expect(f.MEDIA.objects.has(done.motionKey!)).toBe(true);expect(f.MEDIA.objects.has(done.finalKey!)).toBe(true)
  const posts=calls.filter(c=>c.method==='POST')
  expect(posts.filter(c=>c.url.includes('elevenlabs'))).toHaveLength(1)
  expect(posts.filter(c=>c.url.endsWith('/image2video'))).toHaveLength(1)
  expect(posts.find(c=>c.url.endsWith('/image2video'))!.body).toMatchObject({sound:'off',mode:'pro',cfg_scale:0.45,duration:'5',prompt:DEFAULT_MOTION_DIRECTION_PROMPT,negative_prompt:DEFAULT_MOTION_NEGATIVE_PROMPT})
  expect(posts.filter(c=>c.url.endsWith('/identify-face'))).toHaveLength(1)
  expect(posts.filter(c=>c.url.endsWith('/advanced-lip-sync'))).toHaveLength(1)
  expect(posts.find(c=>c.url.endsWith('/advanced-lip-sync'))!.body).toMatchObject({session_id:'face-session',face_choose:[{face_id:'0',sound_volume:1,original_audio_volume:0}]})
  expect(JSON.stringify(done)).not.toContain('https://')
  for(let i=0;i<3;i++)await advancePhase2(f.store,'video',video.id)
  expect(calls.filter(c=>c.method==='POST')).toHaveLength(4)
 })
 it('uses a short successful voice and selects Kling’s minimum 3-second duration',async()=>{
  const f=await fixture(),{calls}=mockTransport({frames:90}),voice=await completeVoice(f)
  expect(voice.status).toBe('completed');expect(voice.durationSeconds).toBeLessThan(5);expect(f.MEDIA.objects.has(voice.audioKey!)).toBe(true)
  const video=await createVideo(f,voice)
  expect(video.duration).toBe(3);expect(calls).toHaveLength(1)
  expect(calls.some(c=>c.url.endsWith('/image2video'))).toBe(false)
 })
 it.each(['motion','lip'])('never retries an ambiguous %s submission',async which=>{
  const f=await fixture(),{calls}=mockTransport({failMotion:which==='motion',failLip:which==='lip'}),voice=await completeVoice(f),video=await createVideo(f,voice)
  for(let i=0;i<7;i++)await tick(f,video.id)
  expect((await f.repo.get<VideoJob>('video_jobs',video.id)).status).toBe('failed')
  expect(calls.filter(c=>c.method==='POST'&&c.url.endsWith(which==='motion'?'/image2video':'/advanced-lip-sync'))).toHaveLength(1)
 })
 it('requires an unambiguous visible face before paying for lip sync',async()=>{
  const f=await fixture(),{calls}=mockTransport({badFace:true}),voice=await completeVoice(f),video=await createVideo(f,voice)
  for(let i=0;i<5;i++)await tick(f,video.id)
  expect((await f.repo.get<VideoJob>('video_jobs',video.id)).error).toContain('single usable face')
  expect(calls.some(c=>c.url.endsWith('/advanced-lip-sync'))).toBe(false)
 })
 it('does not report completed when R2 persistence fails',async()=>{
  const f=await fixture(),{calls}=mockTransport(),voice=await completeVoice(f),video=await createVideo(f,voice)
  await tick(f,video.id)
  vi.spyOn(f.env.MEDIA,'put').mockRejectedValueOnce(Error('R2 unavailable'))
  await tick(f,video.id)
  expect((await f.repo.get<VideoJob>('video_jobs',video.id)).status).toBe('failed')
  expect(calls.some(c=>c.url.endsWith('/advanced-lip-sync'))).toBe(false)
 })
 it('keeps mock mode zero-outbound even with credentials configured',async()=>{
  const f=await fixture(true),spy=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('NO NETWORK'))
  const voice=await completeVoice(f),video=await createVideo(f,voice)
  for(let i=0;i<6;i++)await tick(f,video.id)
  const done=await f.repo.get<VideoJob>('video_jobs',video.id)
  expect(done.status).toBe('completed');expect(done.mock).toBe(true);expect(done.finalKey).toBeUndefined();expect(voice.audioKey).toBeUndefined();expect(spy).not.toHaveBeenCalled()
 })
 it('stops before submitting when a persisted attempt lost its response or was abandoned',async()=>{
  const f=await fixture(),{calls}=mockTransport(),v=await startVoice(f.store,{projectId:f.projectId,script:'Hello',language:'en'})
  f.db.run("UPDATE voiceover_generations SET value=json_set(value,'$.attemptedAt','before-crash','$.status','generating') WHERE id=?",[v.id])
  expect((await advancePhase2(f.store,'voice',v.id)).status).toBe('failed');expect(calls).toHaveLength(0)
 })
 it('isolates jobs, inputs, state and media by authenticated owner',async()=>{
  const f=await fixture(true),voice=await completeVoice(f),video=await createVideo(f,voice),other=new CloudStore(f.env,'bob')
  await expect(new Phase2Store(other).get('video_jobs',video.id)).rejects.toThrow('unavailable')
  await expect(phase2State(other,f.projectId)).rejects.toThrow()
  await expect(startVoice(other,{projectId:f.projectId,script:'Hello',language:'en'})).rejects.toThrow()
  for(const path of ['/api/video/status/'+video.id,'/api/voiceover/'+voice.id+'/audio','/api/video/'+video.id+'/final']){
   const response=await handle(new Request('https://studio.example.com'+path,{headers:{'Cf-Access-Jwt-Assertion':'bob'}}),f.env)
   expect(response.status).toBe(404)
  }
  expect((await handle(new Request('https://studio.example.com/api/video/status/'+video.id),f.env)).status).toBe(401)
 })
 it('HTTP submissions require same-origin approval and return durable jobs immediately',async()=>{
  const f=await fixture(true),spy=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('NO NETWORK'))
  const body={projectId:f.projectId,script:'Hello',language:'en'},headers={'Cf-Access-Jwt-Assertion':'alice','Content-Type':'application/json','X-Synapse-Web':'1',Origin:'https://studio.example.com'}
  const send=(h:any)=>handle(new Request('https://studio.example.com/api/voiceover',{method:'POST',headers:h,body:JSON.stringify(body)}),f.env)
  expect((await send({...headers,Origin:'https://evil.example'})).status).toBe(403)
  const r=await send(headers);expect(r.status).toBe(202);expect((await r.json() as any).value.status).toBe('queued');expect(spy).not.toHaveBeenCalled()
 })
})

describe('Phase 2A additional failure guards',()=>{
 it('defaults to mock and rejects unsafe settings',()=>{expect(parseServerEnv({}).USE_MOCK_ETAPE_2).toBe(true);expect(()=>parseServerEnv({USE_MOCK_ETAPE_2:'yes'})).toThrow();expect(()=>parseServerEnv({KLING_VIDEO_RESOLUTION:'1080p'})).toThrow()})
 it('keeps a failed final R2 write from becoming a completed job',async()=>{
  const f=await fixture(),{calls}=mockTransport(),voice=await completeVoice(f),video=await createVideo(f,voice)
  for(let i=0;i<4;i++)await tick(f,video.id)
  expect((await tick(f,video.id)).status).toBe('saving_video')
  vi.spyOn(f.env.MEDIA,'put').mockRejectedValueOnce(Error('Final storage failed'))
  const result=await tick(f,video.id)
  expect(result.status).toBe('failed');expect(result.finalKey).toBeUndefined()
  await tick(f,video.id)
  expect(calls.filter(c=>c.url.endsWith('/advanced-lip-sync')&&c.method==='POST')).toHaveLength(1)
 })
 it('enabling mock mode stops queued real submissions',async()=>{
  const f=await fixture(),spy=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('NO NETWORK'))
  const voice=await startVoice(f.store,{projectId:f.projectId,script:'Hello',language:'en'})
  f.env.USE_MOCK_ETAPE_2='true'
  const result=await advancePhase2(f.store,'voice',voice.id)
  expect(result.status).toBe('queued');expect(spy).not.toHaveBeenCalled()
 })
 it('rejects changed inputs under the same idempotency key',async()=>{
  const f=await fixture(true),requestId=crypto.randomUUID()
  await startVoice(f.store,{projectId:f.projectId,script:'Hello',language:'en',requestId})
  await expect(startVoice(f.store,{projectId:f.projectId,script:'Different',language:'en',requestId})).rejects.toThrow('different inputs')
 })
})

it('Cron advances only previously authorized queued records without a browser',async()=>{
 const f=await fixture(true),spy=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('NO NETWORK'))
 const voice=await startVoice(f.store,{projectId:f.projectId,script:'Hello',language:'en'})
 await scheduledPhase2(f.env)
 const done=await f.repo.get<VoiceGeneration>('voiceover_generations',voice.id)
 expect(done.status).toBe('completed')
 const video=await createVideo(f,done)
 await scheduledPhase2(f.env)
 expect((await f.repo.get<VideoJob>('video_jobs',video.id)).status).toBe('generating_motion')
 expect(spy).not.toHaveBeenCalled()
})

describe('voice configuration visibility',()=>{
 it('reports the configured default without exposing credentials or calling providers',async()=>{
  const f=await fixture(false),outbound=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('No outbound permitted'));
  const state=await phase2State(f.store,f.projectId);
  expect(state).toMatchObject({mock:false,voiceProviderConfigured:true,defaultVoiceConfigured:true,voiceConfigured:true});
  expect(JSON.stringify(state)).not.toContain('fixture-eleven');expect(JSON.stringify(state)).not.toContain('fixture-voice');
  const voice=await startVoice(f.store,{projectId:f.projectId,script:'Hello world.',language:'en'});
  expect(voice.voiceId).toBe('fixture-voice');expect(outbound).not.toHaveBeenCalled();
 });
 it('generates video from the saved prompt defaults without an OpenAI motion-prompt key',async()=>{
  const f=await fixture(false),{spy}=mockTransport(),voice=await completeVoice(f)
  spy.mockClear();f.env.OPENAI_API_KEY=undefined
  expect(await phase2State(f.store,f.projectId)).toMatchObject({videoConfigured:true,motionPromptConfigured:false})
  const job=await createVideo(f,voice)
  expect(job.motionPromptPlan).toEqual({prompt:DEFAULT_MOTION_DIRECTION_PROMPT,negative_prompt:DEFAULT_MOTION_NEGATIVE_PROMPT,cfg_scale:0.45,mode:'pro'})
  expect(spy).not.toHaveBeenCalled()
 });
 it('separates mock availability from actual provider configuration',async()=>{
  const f=await fixture(true);f.env.ELEVENLABS_API_KEY=undefined;f.env.ELEVENLABS_DEFAULT_VOICE_ID=undefined;
  expect(await phase2State(f.store,f.projectId)).toMatchObject({mock:true,voiceConfigured:true,voiceProviderConfigured:false,defaultVoiceConfigured:false});
 });
});

describe('Phase 2 saved media HTTP contract',()=>{
 it('returns authenticated playable URLs, range reads and download headers after R2 persistence',async()=>{
  const f=await fixture();mockTransport();const voice=await completeVoice(f)
  expect(voice.audioUrl).toBe('/api/voiceover/'+voice.id+'/audio')
  const headers={'Cf-Access-Jwt-Assertion':'alice'}
  const audio=await handle(new Request('https://studio.example.com'+voice.audioUrl,{headers}),f.env)
  expect(audio.status).toBe(200);expect(audio.headers.get('content-type')).toBe('audio/mpeg')
  expect((await audio.arrayBuffer()).byteLength).toBeGreaterThan(1000)
  const range=await handle(new Request('https://studio.example.com'+voice.audioUrl,{headers:{...headers,Range:'bytes=0-99'}}),f.env)
  expect(range.status).toBe(206);expect((await range.arrayBuffer()).byteLength).toBe(100)
  const video=await createVideo(f,voice)
  for(let i=0;i<7;i++)await tick(f,video.id)
  const done=await f.repo.get<VideoJob>('video_jobs',video.id)
  expect(done.finalUrl).toBe('/api/video/'+video.id+'/final')
  const response=await handle(new Request('https://studio.example.com'+done.finalUrl,{headers}),f.env)
  expect(response.status).toBe(200);expect(response.headers.get('content-type')).toBe('video/mp4')
  expect((await response.arrayBuffer()).byteLength).toBe(readFileSync('tests/fixtures/phase2-final.mp4').length)
  const download=await handle(new Request('https://studio.example.com'+done.finalUrl+'?download',{headers}),f.env)
  expect(download.headers.get('content-disposition')).toContain('.mp4')
  const denied=await handle(new Request('https://studio.example.com'+done.finalUrl,{headers:{'Cf-Access-Jwt-Assertion':'bob'}}),f.env)
  expect(denied.status).toBe(404)
 })
 it('deduplicates the active request while the final file is saving',async()=>{
  const f=await fixture();mockTransport();const voice=await completeVoice(f),video=await createVideo(f,voice)
  for(let i=0;i<5;i++)await tick(f,video.id)
  expect((await f.repo.get<VideoJob>('video_jobs',video.id)).status).toBe('saving_video')
  const duplicate=await createVideo(f,voice)
  expect(duplicate.id).toBe(video.id);expect(duplicate.status).toBe('saving_video')
 })
 it('accepts an empty voice field as the server default and never submits on POST without an execution context',async()=>{
  const f=await fixture(),spy=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('NO NETWORK'))
  const response=await handle(new Request('https://studio.example.com/api/voiceover',{method:'POST',headers:{'Cf-Access-Jwt-Assertion':'alice',Origin:'https://studio.example.com','X-Synapse-Web':'1','Content-Type':'application/json'},body:JSON.stringify({projectId:f.projectId,script:'Hello',language:'en',voiceId:'   '})}),f.env)
  expect(response.status).toBe(202);expect((await response.json() as any).value.voiceId).toBe('fixture-voice');expect(spy).not.toHaveBeenCalled()
 })
})

describe('Phase 2 provider errors',()=>{
 it('keeps actionable provider error codes and redacts secrets without a retry',async()=>{
  const f=await fixture(),outbound=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({detail:{status:'invalid_api_key',message:'Rejected fixture-eleven. Check key permissions.'}},{status:401}))
  const result=await completeVoice(f)
  expect(result.status).toBe('failed');expect(result.audioUrl).toBeUndefined()
  expect(result.error).toContain('HTTP 401');expect(result.error).toContain('invalid_api_key');expect(result.error).not.toContain('fixture-eleven')
  await advancePhase2(f.store,'voice',result.id);expect(outbound).toHaveBeenCalledTimes(1)
 })
 it('uses the default motion prompt when the image has no saved Thinker motion prompt',async()=>{
  const f=await fixture(),{calls}=mockTransport(),voice=await completeVoice(f)
  calls.length=0
  f.db.run("UPDATE synapse_generations SET value=json_set(value,'$.thinkerOutput.visual_track.kling_motion_prompt','') WHERE id=?",[f.imageId])
  const job=await createVideo(f,voice)
  expect(job.motionPrompt).toBe(DEFAULT_MOTION_DIRECTION_PROMPT)
  expect(job.negativePrompt).toBe(DEFAULT_MOTION_NEGATIVE_PROMPT)
  expect(calls).toHaveLength(0)
 })
})

describe('Production provider repair',()=>{
 it('switches from a rejected ElevenLabs payment to explicit OpenAI speech and serves the exact saved MP3',async()=>{
  const f=await fixture()
  const audio=readFileSync('tests/fixtures/phase2-voice.mp3')
  const outbound=vi.spyOn(globalThis,'fetch').mockImplementation(async (url,init)=>{
   if(String(url).includes('elevenlabs.io'))return Response.json({detail:{status:'payment_issue',message:'Invoice unpaid.'}},{status:401})
   expect(String(url)).toBe('https://api.openai.com/v1/audio/speech')
   expect(JSON.parse(String(init?.body))).toEqual({model:'gpt-4o-mini-tts',voice:'marin',input:'Hello world.',response_format:'mp3'})
   return new Response(new Uint8Array(audio),{headers:{'Content-Type':'audio/mpeg'}})
  })
  const failed=await completeVoice(f)
  expect(failed.status).toBe('failed');expect(failed.error).toContain('payment_issue')
  expect(outbound).toHaveBeenCalledTimes(1)
  const request={projectId:f.projectId,script:'Hello world.',language:'en' as const,provider:'openai' as const,requestId:crypto.randomUUID()}
  const created=await startVoice(f.store,request),same=await startVoice(f.store,request)
  expect(same.id).toBe(created.id)
  await Promise.all([advancePhase2(f.store,'voice',created.id),advancePhase2(f.store,'voice',created.id)])
  const saved=await f.repo.get<VoiceGeneration>('voiceover_generations',created.id)
  expect(saved).toMatchObject({status:'completed',provider:'openai',wordTimestamps:[],durationSeconds:mp3Duration(new Uint8Array(audio))})
  expect(outbound).toHaveBeenCalledTimes(2)
  const played=await handle(new Request('https://studio.example.com'+saved.audioUrl,{headers:{'Cf-Access-Jwt-Assertion':'alice',Range:'bytes=0-99'}}),f.env)
  expect(played.status).toBe(206);expect(played.headers.get('content-type')).toBe('audio/mpeg')
  expect(Buffer.from(await played.arrayBuffer())).toEqual(audio.subarray(0,100))
 })

 it.each(['kling-4.0','kling-4.0-flash'] as const)('uses one %s submission, reconciles a lost response, and serves the validated saved video',async(model)=>{
  const f=await fixture(),image=await f.repo.image(f.imageId)
  const png=new Uint8Array(readFileSync('src/renderer/public/samples/sample-product.png'))
  await f.MEDIA.put(f.store.key(image.assetId!),png)
  const request={projectId:f.projectId,imageGenerationId:f.imageId,route:'broll' as const,duration:5,motionPrompt:'Blink softly.',requestId:crypto.randomUUID()}
  f.env.SYNAPSE_KLING_MODEL=model==='kling-4.0'?'kling 4.0':model
  const video=await startVideo(f.store,{...request,motionModel:model})
  expect(video.motionModel).toBe(model)
  expect(video.providerEndpoint).toBe('/image-to-video/'+model)
  expect(await phase2State(f.store,f.projectId)).toMatchObject({brollModel:model,brollModelError:null})
  const externalId=video.id+'-motion',taskId='flash-task'
  const clip=new Uint8Array(readFileSync('tests/fixtures/phase2-final.mp4'))
  let writes=0
  const outbound=vi.spyOn(globalThis,'fetch').mockImplementation(async (url,init)=>{
   const path=String(url)
   if(path.endsWith('/image-to-video/'+model)){
    writes++
    expect(JSON.parse(String(init?.body))).toEqual({contents:[{type:'prompt',text:'Silent footage, no speech, music or sound. Blink softly.'},{type:'first_frame',url:Buffer.from(png).toString('base64')}],settings:{duration:5,resolution:'720p'},options:{external_task_id:externalId}})
    throw new Error('Lost response after provider accepted the request')
   }
   if(path.endsWith('/tasks?external_task_ids='+externalId))return Response.json({code:0,data:[{id:taskId,external_id:externalId,status:'processing'}]})
   if(path.endsWith('/tasks?task_ids='+taskId))return Response.json({code:0,data:[{id:taskId,status:'succeeded',outputs:[{type:'video',id:'provider-video',url:'https://p1-kling.klingai.com/flash.mp4'}],usage:{output_duration:'5'},billing:[{charge_type:'unit',amount:'3'}]}]})
   if(path==='https://p1-kling.klingai.com/flash.mp4')return new Response(clip,{headers:{'Content-Type':'video/mp4','Content-Length':String(clip.length)}})
   throw new Error('Unexpected provider call: '+path)
  })
  await tick(f,video.id)
  expect((await startVideo(f.store,request)).id).toBe(video.id)
  // Configuration edits cannot reroute/re-submit an accepted or ambiguous job.
  f.env.SYNAPSE_KLING_MODEL=model==='kling-4.0'?'kling-4.0-flash':'kling-4.0'
  expect((await tick(f,video.id)).motionTaskId).toBe(taskId)
  expect((await tick(f,video.id)).status).toBe('saving_video')
  const final=await tick(f,video.id)
  expect(final).toMatchObject({status:'completed',artifactProviderTaskId:taskId,providerBilling:model==='kling-4.0'?{v4:{model,outputDuration:'5',charges:[{type:'unit',amount:'3'}]}}:{flash:{outputDuration:'5',charges:[{type:'unit',amount:'3'}]}}})
  expect(final.finalKey).toContain('/video/final/')
  const response=await handle(new Request('https://studio.example.com'+final.finalUrl,{headers:{'Cf-Access-Jwt-Assertion':'alice'}}),f.env)
  expect(response.status).toBe(200);expect(new Uint8Array(await response.arrayBuffer())).toEqual(finishSilentMp4(clip).bytes)
  expect(final.silentAudioRemoved).toBe(true);expect(final.providerSourceTaskId).toBe(taskId)
  expect(f.MEDIA.objects.get(final.providerSourceKey!)!.bytes).toEqual(clip)
  expect(writes).toBe(1);expect(outbound.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1)
 })

 it('checks the same Kling account’s package coverage using only GET',async()=>{
  const f=await fixture()
  const transport=vi.spyOn(globalThis,'fetch').mockImplementation(async (url,init)=>{
   expect(String(url)).toMatch(/^https:\/\/api-singapore\.klingai\.com\/account\/costs\?/)
   expect(init?.method).toBe('GET')
   return Response.json({code:0,data:{resource_pack_subscribe_infos:[{resource_pack_name:'Video',resource_pack_tier:'flagship',resource_pack_applicable_models:'Kling 4.0 and Kling 4.0 Flash',remaining_quantity:64,total_quantity:64,status:'online'}]}})
  })
  const req=new Request('https://studio.example.com/api/video/kling/readiness',{headers:{'Cf-Access-Jwt-Assertion':'alice'}})
  const response=await handle(req,f.env)
  expect(await response.json()).toMatchObject({ok:true,value:{packages:[{remaining:64,total:64,status:'online'}]}})
  expect(transport).toHaveBeenCalledTimes(1)
 })
})

async function savedFlashFailure(){
 const f=await fixture(),job:VideoJob={id:crypto.randomUUID(),owner:f.owner,projectId:f.projectId,requestId:crypto.randomUUID(),fingerprint:'saved-flash',revision:0,leaseUntil:0,nextPoll:0,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),mock:false,error:'Kling added native audio to the silent motion MP4.',status:'failed',route:'broll',motionModel:'kling-4.0-flash',motionTaskId:'saved-flash-task',motionAttemptedAt:new Date().toISOString(),imageGenerationId:f.imageId,imageAssetId:'fixture',voiceoverGenerationId:'',motionPrompt:'Steady product',duration:5,ratio:'9:16',resolution:'720p'}
 await f.repo.insert('video_jobs',job)
 const finalKey=f.owner+'/projects/'+f.projectId+'/video/final/'+job.id+'.mp4',bytes=new Uint8Array(readFileSync('tests/fixtures/phase2-final.mp4'))
 await f.MEDIA.put(finalKey,bytes)
 return {...f,job,finalKey,bytes}
}
describe('recover already-paid Flash output without generation',()=>{
 it('is idempotent, preserves originals and task IDs, and serves authenticated silent playback',async()=>{
  const f=await savedFlashFailure(),fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('No provider allowed'))
  const attempts=await Promise.allSettled(Array.from({length:4},()=>finishSavedVideo(f.store,f.job.id)))
  expect(attempts.some(r=>r.status==='fulfilled')).toBe(true)
  await Promise.all([tick(f,f.job.id),tick(f,f.job.id)])
  const done=await f.repo.get<VideoJob>('video_jobs',f.job.id)
  expect(done).toMatchObject({status:'completed',artifactProviderTaskId:'saved-flash-task',silentAudioRemoved:true})
  expect(f.MEDIA.objects.get(done.providerSourceKey!)!.bytes).toEqual(f.bytes)
  expect(mp4Metadata(f.MEDIA.objects.get(done.finalKey!)!.bytes).hasAudio).toBe(false)
  expect((await finishSavedVideo(f.store,f.job.id)).id).toBe(done.id)
  const playback=await handle(new Request('https://studio.example.com'+done.finalUrl,{headers:{'Cf-Access-Jwt-Assertion':'alice',Range:'bytes=0-99'}}),f.env)
  expect(playback.status).toBe(206);expect(playback.headers.get('content-type')).toBe('video/mp4')
  const denied=await handle(new Request('https://studio.example.com'+done.finalUrl,{headers:{'Cf-Access-Jwt-Assertion':'bob'}}),f.env)
  expect(denied.status).toBe(404);expect(fetcher).not.toHaveBeenCalled()
 })
 it('rejects cross-owner jobs, wrong provenance, missing files and another active generation',async()=>{
  const f=await savedFlashFailure(),fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('No provider allowed'))
  await expect(finishSavedVideo(new CloudStore(f.env,'other'),f.job.id)).rejects.toThrow('account')
  const wrong={...f.job,providerSourceTaskId:'other-task',revision:1};await f.repo.compareAndSwap('video_jobs',f.job,wrong)
  await expect(finishSavedVideo(f.store,f.job.id)).rejects.toThrow('provider task does not match')
  const restored={...f.job,revision:2};await f.repo.compareAndSwap('video_jobs',wrong,restored)
  await f.MEDIA.delete(f.finalKey)
  await expect(finishSavedVideo(f.store,f.job.id)).rejects.toThrow('No saved image-to-video MP4')
  expect((await f.repo.get<VideoJob>('video_jobs',f.job.id)).leaseUntil).toBe(0)
  await f.repo.insert('video_jobs',{...f.job,id:crypto.randomUUID(),requestId:crypto.randomUUID(),status:'queued'})
  await expect(finishSavedVideo(f.store,f.job.id)).rejects.toThrow('Another video is still running')
  expect(fetcher).not.toHaveBeenCalled()
 })
 it('retains the provider source when validation fails, without publishing success',async()=>{
  const f=await savedFlashFailure(),fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('No provider allowed'))
  const wrongDuration={...f.job,duration:10,revision:1};await f.repo.compareAndSwap('video_jobs',f.job,wrongDuration)
  await finishSavedVideo(f.store,f.job.id);const result=await tick(f,f.job.id)
  expect(result.status).toBe('failed');expect(result.error).toContain('requested video is 10s')
  expect(result.finalUrl).toBeUndefined();expect(f.MEDIA.objects.get(result.providerSourceKey!)!.bytes).toEqual(f.bytes)
  expect(fetcher).not.toHaveBeenCalled()
 })
})

describe('model selection preflight isolation',()=>{
 it('blocks stale/invalid B-roll selection before saving a job or calling a provider',async()=>{
  const f=await fixture(true),calls=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Unexpected outbound request'))
  f.env.SYNAPSE_KLING_MODEL='kling 4.0'
  const input={projectId:f.projectId,imageGenerationId:f.imageId,route:'broll' as const,duration:5,requestId:crypto.randomUUID()}
  await expect(startVideo(f.store,{...input,motionModel:'kling-4.0-flash'})).rejects.toMatchObject({status:409})
  f.env.SYNAPSE_KLING_MODEL='unsupported'
  expect(await phase2State(f.store,f.projectId)).toMatchObject({brollModel:null,brollModelError:expect.stringContaining('SYNAPSE_KLING_MODEL'),voiceConfigured:true})
  await expect(startVideo(f.store,input)).rejects.toMatchObject({status:503})
  expect(await f.repo.list('video_jobs',f.projectId)).toHaveLength(0)
  expect((await startVoice(f.store,{projectId:f.projectId,script:'Hello world.',language:'en'})).status).toBe('queued')
  expect(calls).not.toHaveBeenCalled()
 })
 it('keeps mock-mode Kling 4.0 completely offline and distinguishes new-model requests',async()=>{
  const f=await fixture(true),calls=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Unexpected outbound request'))
  f.env.SYNAPSE_KLING_MODEL='kling 4.0'
  const input={projectId:f.projectId,imageGenerationId:f.imageId,route:'broll' as const,duration:5,requestId:crypto.randomUUID()}
  const job=await startVideo(f.store,input)
  expect((await startVideo(f.store,input)).id).toBe(job.id)
  await tick(f,job.id);await tick(f,job.id)
  f.env.SYNAPSE_KLING_MODEL='kling-4.0-flash'
  await expect(startVideo(f.store,input)).rejects.toMatchObject({status:409})
  expect(calls).not.toHaveBeenCalled()
 })
})

const darijaScript = '  كتقلب على تخزين؟\nشوف هاد الديسك، زوين بزّاف.\n  '

async function speechFixture(mock=false) {
 const f=await fixture(mock)
 f.env.SYNAPSE_KLING_MODEL='kling 4.0'
 const image=await f.repo.image(f.imageId)
 const png=new Uint8Array(readFileSync('src/renderer/public/samples/sample-product.png'))
 await f.MEDIA.put(f.store.key(image.assetId!),png)
 const input={
  projectId:f.projectId,imageGenerationId:f.imageId,route:'kling_native',motionModel:KLING_NATIVE_MODEL,
  expectedEndpoint:KLING_NATIVE_ENDPOINT,scriptApproved:true,approvedScript:'This drive keeps my projects close.',
  motionPrompt:'Steady eye-level camera and natural blinks.',duration:5,requestId:crypto.randomUUID(),
 }
 function request(body:unknown,owner='alice'){
  return handle(new Request('https://studio.example.com/api/video/generate',{method:'POST',headers:{
   Origin:'https://studio.example.com','X-Synapse-Web':'1','Content-Type':'application/json','Cf-Access-Jwt-Assertion':owner,
  },body:JSON.stringify(body)}),f.env)
 }
 return {...f,png,input,request}
}

function speechTransport(options:{remaining?:number;models?:string;silent?:boolean;timeout?:boolean;reject?:boolean;rejectLanguage?:boolean;wrongTask?:boolean;offline?:boolean}={}) {
 const clip=new Uint8Array(readFileSync(options.silent?'tests/fixtures/phase2-motion.mp4':'tests/fixtures/phase2-final.mp4'))
 const url='https://p1-kling.klingai.com/native-speech.mp4'
 const taskId='fixture-native-task'
 const calls:{method:string;path:string;body:any}[]=[]
 let externalId=''
 vi.spyOn(globalThis,'fetch').mockImplementation(async (input,init)=>{
  const address=new URL(String(input)),method=init?.method||'GET',body=init?.body?JSON.parse(String(init.body)):null
  calls.push({method,path:address.pathname+address.search,body})
  if(address.pathname==='/account/costs'&&method==='GET'){
   if(options.offline)throw Error('Unavailable account API')
   return Response.json({code:0,data:{resource_pack_subscribe_infos:[{
    resource_pack_tier:'flagship',status:'online',resource_pack_applicable_models:options.models??'Available only for Kling 4.0 and Kling 4.0 Flash',
    remaining_quantity:options.remaining??52,total_quantity:64,
   }]}})
  }
  if(address.pathname===KLING_NATIVE_ENDPOINT&&method==='POST'){
   externalId=body.options.external_task_id
   if(options.reject)return Response.json({code:1102,message:'Account balance not enough'},{status:429})
   if(options.rejectLanguage)return Response.json({code:1201,message:'This dialogue language was rejected for native speech.'},{status:400})
   if(options.timeout)throw new DOMException('Lost response','TimeoutError')
   return Response.json({code:0,data:{id:taskId,status:'submitted'}})
  }
  if(address.pathname==='/tasks'&&method==='GET')return Response.json({code:0,data:[
   {id:'unrelated-task',external_id:'mismatch',status:'succeeded',outputs:[{id:'unrelated-output',type:'video',url:'https://p1-kling.klingai.com/stale.mp4'}]},
   ...(!options.wrongTask?[{id:taskId,external_id:externalId,status:'succeeded',
    outputs:[{id:'native-result',type:'video',url}],usage:{output_duration:'5'},billing:[{charge_type:'unit',amount:'5'}],
   }]:[]),
  ]})
  if(String(input)===url&&method==='GET')return new Response(clip,{headers:{'Content-Type':'video/mp4','Content-Length':String(clip.length)}})
  throw Error('Unexpected outbound route: '+address.pathname)
 })
 return {clip,taskId,calls}
}

describe('Kling 4.0 video and native speech',()=>{
 it.each(['en','fr','ar-MA'] as const)('submits one %s Omni job and serves the exact audio-bearing MP4 through authenticated preview and download',async language=>{
  const f=await speechFixture(),transport=speechTransport()
  const project=await f.repo.project(f.projectId)
  await f.store.put('phase1_projects',{...project,brief:{...project.brief,language}})
  const scripts={en:f.input.approvedScript,fr:'Ce disque garde mes projets à portée de main.','ar-MA':darijaScript}
  const input={...f.input,approvedScript:scripts[language]}
  const [first,duplicate]=await Promise.all([f.request(input),f.request(input)])
  expect(first.status).toBe(202);expect(duplicate.status).toBe(202)
  const {value:job}=await first.json()
  expect((await duplicate.json()).value.id).toBe(job.id)
  expect(job).toMatchObject({route:'kling_native',motionModel:'kling-4.0',configuredMotionModel:'kling 4.0',providerEndpoint:KLING_NATIVE_ENDPOINT,voiceoverGenerationId:'',speech:{language,script:input.approvedScript}})
  expect(transport.calls.every(c=>c.method==='GET')).toBe(true)
  await Promise.all([advancePhase2(f.store,'video',job.id),advancePhase2(f.store,'video',job.id)])
  const posts=transport.calls.filter(c=>c.method==='POST')
  expect(posts).toHaveLength(1)
  expect(posts[0]).toMatchObject({path:'/omni-video/kling-4.0',body:{contents:[
   {type:'prompt',text:expect.stringContaining('“'+input.approvedScript+'”')},
   {type:'first_frame',id:'presenter',url:Buffer.from(f.png).toString('base64')},
  ],settings:{audio:'native',resolution:'720p',duration:5,aspect_ratio:'9:16'},options:{external_task_id:job.id+'-motion'}}})
  expect(Object.keys(posts[0].body)).toEqual(['contents','settings','options'])
  const names={en:'English',fr:'French','ar-MA':'Moroccan Darija'}
  expect(posts[0].body.contents[0].text).toContain('audible '+names[language]+' voice')
  expect((await tick(f,job.id)).status).toBe('saving_video')
  const done=await tick(f,job.id)
  expect(done).toMatchObject({status:'completed',motionTaskId:transport.taskId,artifactProviderTaskId:transport.taskId,motionVideoId:'native-result',providerBilling:{v4:{model:'kling-4.0',charges:[{type:'unit',amount:'5'}]}}})
  expect(done.finalKey).toContain('/video/final/'+job.id+'.mp4')
  expect(done.silentAudioRemoved).toBeUndefined()
  expect(done.lipTaskId).toBeUndefined()
  expect(f.MEDIA.objects.get(done.finalKey!)!.bytes).toEqual(transport.clip)
  expect(mp4Metadata(transport.clip).hasAudio).toBe(true)
  const auth={'Cf-Access-Jwt-Assertion':'alice'}
  const origin='https://studio.example.com'
  const preview=await handle(new Request(origin+done.finalUrl,{headers:{...auth,Range:'bytes=0-99'}}),f.env)
  expect(preview.status).toBe(206);expect(preview.headers.get('content-type')).toBe('video/mp4')
  expect(new Uint8Array(await preview.arrayBuffer())).toEqual(transport.clip.slice(0,100))
  const download=await handle(new Request(origin+done.finalUrl+'?download',{headers:auth}),f.env)
  expect(download.headers.get('content-disposition')).toContain('attachment')
  expect(new Uint8Array(await download.arrayBuffer())).toEqual(transport.clip)
  const unauthorized=await handle(new Request(origin+done.finalUrl,{headers:{'Cf-Access-Jwt-Assertion':'bob'}}),f.env)
  expect(unauthorized.status).toBe(404)
  expect((await f.request(input)).status).toBe(202)
  expect(transport.calls.filter(c=>c.method==='POST')).toHaveLength(1)
 })
 it('reconciles a lost submission by external ID without a paid retry',async()=>{
  const f=await speechFixture(),transport=speechTransport({timeout:true})
  const {value:job}=await (await f.request(f.input)).json()
  expect((await tick(f,job.id)).motionTaskId).toBeUndefined()
  expect((await tick(f,job.id)).motionTaskId).toBe(transport.taskId)
  expect(transport.calls.some(c=>c.path==='/tasks?external_task_ids='+job.id+'-motion'&&c.method==='GET')).toBe(true)
  await tick(f,job.id)
  expect((await tick(f,job.id)).status).toBe('completed')
  expect(transport.calls.filter(c=>c.method==='POST')).toHaveLength(1)
 })
 it('does not select a returned video without audio or a different task',async()=>{
  const f=await speechFixture(),transport=speechTransport({silent:true})
  const {value:job}=await (await f.request(f.input)).json()
  await tick(f,job.id);await tick(f,job.id)
  const done=await tick(f,job.id)
  expect(done).toMatchObject({status:'failed',error:expect.stringContaining('without an audio track')})
  expect(done.finalKey).toBeUndefined()
  const notPlayable=await handle(new Request('https://studio.example.com/api/video/'+job.id+'/final',{headers:{'Cf-Access-Jwt-Assertion':'alice'}}),f.env)
  expect(notPlayable.status).toBe(404)
  const second=await speechFixture(),other=speechTransport({wrongTask:true})
  const {value:next}=await (await second.request(second.input)).json()
  await tick(second,next.id);await tick(second,next.id)
  expect((await second.repo.get<VideoJob>('video_jobs',next.id)).finalKey).toBeUndefined()
  expect(other.calls.some(c=>c.path.endsWith('.mp4'))).toBe(false)
  expect(transport.calls.filter(c=>c.method==='POST')).toHaveLength(1)
 })
 it('preserves a Kling rejection of Darija without resubmitting or changing routes',async()=>{
  const f=await speechFixture(),transport=speechTransport({rejectLanguage:true})
  const project=await f.repo.project(f.projectId)
  await f.store.put('phase1_projects',{...project,brief:{...project.brief,language:'ar-MA'}})
  const input={...f.input,approvedScript:darijaScript}
  const {value:job}=await (await f.request(input)).json()
  const failed=await tick(f,job.id)
  expect(failed).toMatchObject({route:'kling_native',status:'failed',error:"Kling returned HTTP 400 (1201): This dialogue language was rejected for native speech. No automatic retry was made."})
  expect(failed.finalUrl).toBeUndefined()
  const {value:replayed}=await (await f.request(input)).json()
  expect(replayed.id).toBe(job.id)
  expect((await tick(f,job.id)).error).toBe(failed.error)
  expect(transport.calls.map(({method,path})=>[method,path.split('?')[0]])).toEqual([['GET','/account/costs'],['POST',KLING_NATIVE_ENDPOINT]])
 })
 it('blocks a brief set to Arabic before any outbound request',async()=>{
  const f=await speechFixture(),outbound=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Unexpected call'))
  const project=await f.repo.project(f.projectId)
  await f.store.put('phase1_projects',{...project,brief:{...project.brief,language:'ar'}})
  const res=await f.request(f.input)
  expect(res.status).toBe(400);expect((await res.json()).error).toContain('Choose English, French or Moroccan Darija')
  expect(await f.repo.list('video_jobs',f.projectId)).toHaveLength(0)
  expect(outbound).not.toHaveBeenCalled()
 })
 it('rejects cached B-roll, mismatched models, missing script approval, other owners and Flash configuration',async()=>{
  const f=await speechFixture(),outbound=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Unexpected call'))
  for(const body of [
   {...f.input,route:'broll',expectedEndpoint:'/image-to-video/kling-4.0'},
   {...f.input,motionModel:'kling-4.0-flash'}, {...f.input,expectedEndpoint:'/v1/videos/image2video'},
   {...f.input,scriptApproved:undefined}, {...f.input,voiceoverGenerationId:crypto.randomUUID()},
  ])expect((await f.request(body)).status).toBeGreaterThanOrEqual(400)
  expect((await f.request(f.input,'bob')).status).toBe(404)
  f.env.SYNAPSE_KLING_MODEL='kling-4.0-flash'
  const unsupported=await f.request(f.input)
  expect(unsupported.status).toBe(403)
  expect((await unsupported.json()).error).toContain('requires SYNAPSE_KLING_MODEL=kling-4.0')
  expect(await f.repo.list('video_jobs',f.projectId)).toHaveLength(0)
  expect(outbound).not.toHaveBeenCalled()
 })
 it.each([
  [{remaining:3},402,'requires about 5'],
  [{models:'Available only for Kling 4.0 Flash'},503,'did not report an active Flagship package'],
  [{offline:true},503,'could not be verified'],
 ] as const)('stops before submission when funding is blocked or unverified (%j)',async(options,status,message)=>{
  const f=await speechFixture(),transport=speechTransport(options)
  const result=await f.request(f.input)
  expect(result.status).toBe(status);expect((await result.json()).error).toContain(message)
  expect(transport.calls.map(c=>c.method)).toEqual(['GET'])
  expect(await f.repo.list('video_jobs',f.projectId)).toHaveLength(0)
 })
 it('stores provider credit rejection and blocks another paid launch even if package totals still look sufficient',async()=>{
  const f=await speechFixture(),transport=speechTransport({reject:true})
  const {value:job}=await (await f.request(f.input)).json()
  expect((await tick(f,job.id)).status).toBe('failed')
  expect((await phase2State(f.store,f.projectId)).speechMethods.kling_native.status).toBe('rejected')
  const second=await f.request({...f.input,requestId:crypto.randomUUID()})
  expect(second.status).toBe(402)
  expect(transport.calls.filter(c=>c.method==='POST')).toHaveLength(1)
 })
 it('exposes only current Kling 4.0 speech methods after a historical Avatar rejection',async()=>{
  const f=await speechFixture(),outbound=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Unexpected call'))
  f.env.SYNAPSE_KLING_AVATAR_ENABLED='true'
  f.env.SYNAPSE_KLING_LEGACY_ENABLED='false'
  const rejected:VideoJob={
   ...f.input,id:crypto.randomUUID(),route:'avatar',owner:f.owner,status:'failed',fingerprint:'prior-approval',mock:false,
   requestId:crypto.randomUUID(),revision:0,leaseUntil:0,nextPoll:0,createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',
   ratio:'9:16',resolution:'provider_default',voiceoverGenerationId:'',imageAssetId:'',
   error:'Kling returned HTTP 429 (1102): Account balance not enough',
  }
  await f.repo.insert('video_jobs',rejected)
  const methods=(await phase2State(f.store,f.projectId)).speechMethods
  expect(Object.keys(methods).sort()).toEqual(['kling_lipsync','kling_native'])
  expect(methods.kling_native.status).toBe('ready')
  expect(outbound).not.toHaveBeenCalled()
 })
 it('does not call Kling in mock mode even with sufficient-looking credentials',async()=>{
  const f=await speechFixture(true),outbound=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Unexpected call'))
  const {value:job}=await (await f.request(f.input)).json()
  for(let i=0;i<3;i++)await tick(f,job.id)
  expect(await f.repo.get('video_jobs',job.id)).toMatchObject({mock:true,status:'completed',route:'kling_native'})
  expect(outbound).not.toHaveBeenCalled()
 })
})

import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {existsSync,readdirSync,readFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
// Real workerd, synthetic credentials, all outbound traffic handled locally.
// Optional: SYNAPSE_WRANGLER_PATH points to an installed wrangler/bin/wrangler.js.
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
let req=createRequire(import.meta.url)
try{req.resolve('miniflare')}catch{
 const candidates=[process.env.SYNAPSE_WRANGLER_PATH].filter(Boolean)
 const cache=process.env.LOCALAPPDATA&&join(process.env.LOCALAPPDATA,'pnpm-cache','dlx')
 if(!process.env.SYNAPSE_WRANGLER_PATH&&cache&&existsSync(cache))for(const hash of readdirSync(cache)){
  let runs;try{runs=readdirSync(join(cache,hash))}catch{continue}
  for(const run of runs){
   const store=join(cache,hash,run,'node_modules','.pnpm')
   let packages;try{packages=readdirSync(store)}catch{continue}
   for(const pkg of packages.filter(n=>n.startsWith('wrangler@')))candidates.push(join(store,pkg,'node_modules','wrangler','bin','wrangler.js'))
  }
 }
 for(const entry of candidates){try{const r=createRequire(resolve(entry));r.resolve('miniflare');r.resolve('esbuild');req=r;break}catch{}}
 try{req.resolve('miniflare')}catch{throw Error('Install miniflare/esbuild or set SYNAPSE_WRANGLER_PATH. This test never downloads dependencies.')}
}
console.log('Resolving local Workers runtime.');
const {Miniflare,convertV4MiniflareOptions}=req('miniflare'),{build}=req('esbuild')
console.log('Bundling provider fixture.')
const finishingFixture=readFileSync('tests/fixtures/avatar-extra-tail.mp4').toString('base64')
const source=`
import {finishAvatarMp4} from './cloudflare/native/avatar-media'
import {finishSilentMp4} from './cloudflare/native/silent-media'
import {mp4Metadata} from './cloudflare/native/media'
import {ElevenLabsProvider} from './src/domain/providers/elevenlabs/elevenlabs.provider'
import {KlingProvider} from './src/domain/providers/kling/kling.provider'
export default {async fetch(){
 const result={badReceiverError:'',voice:null,video:null,errors:[]}
 try{const silent=finishSilentMp4(Uint8Array.from(atob('${finishingFixture}'),c=>c.charCodeAt(0)));result.silent={removedAudioTracks:silent.removedAudioTracks,...mp4Metadata(silent.bytes)}}catch(e){result.errors.push({stage:'silent-finishing',message:e.message})}
 try{const finished=finishAvatarMp4(Uint8Array.from(atob('${finishingFixture}'),c=>c.charCodeAt(0)),2.5);const {bytes,...details}=finished;result.finishing=details}catch(e){result.errors.push({stage:'finishing',message:e.message})}
 try{const holder={transport:fetch};await holder.transport('https://blocked.invalid/probe')}catch(e){result.badReceiverError=e.message}
 try{
  const voice=await new ElevenLabsProvider({apiKey:'fixture-eleven',model:'fixture-model',defaultVoiceId:'fixture-default-voice'}).generate({script:'Hello world.',language:'en'})
  result.voice={bytes:voice.audioBytes?.length,duration:voice.durationSeconds,words:voice.wordTimestamps.length}
 }catch(e){result.errors.push({stage:'voice',message:e.message})}
 try{
  const p=new KlingProvider({apiKey:'fixture-kling',baseUrl:'https://api-singapore.klingai.com',resolution:'720p'})
  const m=await p.generate({firstFrameUrl:'aW1hZ2U=',motionPrompt:'Natural movement.',motionPlan:{prompt:'Natural breathing and a soft blink; soft, subtle, understated mouth movements with a relaxed jaw. static shot with very subtle handheld iPhone micro-sway, natural autofocus, natural real-time speed, grounded human physics, candid UGC vibe.',negative_prompt:'wide open mouth, exaggerated jaw drop, screaming mouth, oversized teeth, glowing white teeth, showing lower teeth, over-articulated lips, face warping, hand mutation, finger deformation, morphing, head tilting, excessive movement, sudden zoom, background flicker, blur, low quality, artifacts',cfg_scale:0.45,mode:'pro'},durationSeconds:5,aspectRatio:'9:16',requestId:'fixture-motion'})
  const motion=await p.getStatus(m.taskId),face=await p.identifyFace(motion.videoId,5)
  const lip=await p.lipSync({...face,audioBase64:'YXVkaW8=',duration:5,requestId:'fixture-lip'}),done=await p.lipStatus(lip.taskId)
  result.video={status:done.status,url:done.videoUrl}
  const native=await p.generate({motionModel:'kling-4.0',speech:{script:'I take it everywhere.',language:'en'},firstFrameUrl:'aW1hZ2U=',motionPrompt:'Steady eye-level camera.',durationSeconds:5,aspectRatio:'9:16',requestId:'fixture-native'})
  result.native=await p.getStatus(native.taskId,'kling-4.0')
  const avatar=await p.avatar({imageBase64:'aW1hZ2U=',audioBase64:'YXVkaW8=',prompt:'Relaxed resting mouth, steady product and camera.',requestId:'fixture-avatar'});result.avatar=await p.avatarStatus(avatar.taskId);result.avatarSupport=await p.avatarSupport()
 }catch(e){result.errors.push({stage:'video',message:e.message})}
 return Response.json(result)
}}
`
const bundled=await build({stdin:{resolveDir:root,sourcefile:'phase2-runtime-fixture.ts',contents:source},bundle:true,platform:'browser',format:'esm',write:false})
const frames=new Uint8Array(190*417);for(let i=0;i<190;i++)frames.set([255,251,144,0],i*417)
const text=[...'Hello world.'],calls=[]
const task=(id,status='submitted')=>({code:0,data:{task_id:id,task_status:status,...(status==='succeed'?{task_result:{videos:[{id:id+'-video',url:'https://p1-kling.klingai.com/'+id+'.mp4'}]}}:{})}})
const options={cf:false,workers:[{modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-10-01',outboundService:async request=>{
 const url=new URL(request.url),body=request.method==='POST'?await request.json():null
 calls.push({url:request.url,method:request.method,body})
 if(url.hostname==='api.elevenlabs.io'&&url.pathname==='/v1/text-to-speech/fixture-default-voice/with-timestamps'){
  assert.equal(request.headers.get('xi-api-key'),'fixture-eleven');assert.equal(body.model_id,'fixture-model')
  return Response.json({audio_base64:Buffer.from(frames).toString('base64'),alignment:{characters:text,character_start_times_seconds:text.map((_,i)=>i*4.9/text.length),character_end_times_seconds:text.map((_,i)=>(i+1)*4.9/text.length)}})
 }
 assert.equal(url.hostname,'api-singapore.klingai.com','Unexpected outbound host; no network fallback')
 assert.equal(request.headers.get('Authorization'),'Bearer fixture-kling')
 if(url.pathname==='/omni-video/kling-4.0'&&request.method==='POST'){
  assert.deepEqual(body.settings,{audio:'native',resolution:'720p',duration:5,aspect_ratio:'9:16'})
  assert.match(body.contents[0].text,/“I take it everywhere.”/)
  assert.deepEqual(body.contents[1],{type:'first_frame',url:'aW1hZ2U=',id:'presenter'})
  assert.deepEqual(body.options,{external_task_id:'fixture-native'})
  return Response.json({code:0,data:{id:'native-task',status:'submitted'}})
 }
 if(url.pathname==='/tasks'&&url.searchParams.get('task_ids')==='native-task'){
  assert.equal(request.method,'GET')
  return Response.json({code:0,data:[{id:'native-task',status:'succeeded',outputs:[{id:'native-mp4',type:'video',url:'https://p1-kling.klingai.com/native.mp4'}]}]})
 }
 if(url.pathname==='/v1/videos/avatar/image2video'&&request.method==='POST'){assert.deepEqual(body,{image:'aW1hZ2U=',sound_file:'YXVkaW8=',prompt:'Relaxed resting mouth, steady product and camera.',mode:'std',external_task_id:'fixture-avatar'});return Response.json(task('avatar'))}
 if(url.pathname==='/v1/videos/avatar/image2video/avatar')return Response.json(task('avatar','succeed'))
 if(url.pathname==='/v1/videos/avatar/image2video'&&request.method==='GET')return Response.json({code:0,data:[]})
 if(url.pathname==='/v1/videos/image2video'&&request.method==='POST'){assert.equal(body.sound,'off');assert.equal(body.mode,'pro');assert.equal(body.cfg_scale,0.45);assert.match(body.prompt,/soft, subtle, understated mouth movements with a relaxed jaw/);assert.match(body.negative_prompt,/glowing white teeth/);assert.ok(body.negative_prompt);return Response.json(task('motion'))}
 if(url.pathname==='/v1/videos/image2video/motion')return Response.json(task('motion','succeed'))
 if(url.pathname==='/v1/videos/identify-face')return Response.json({code:0,data:{session_id:'fixture-session',face_data:[{face_id:'0',start_time:0,end_time:5000}]}})
 if(url.pathname==='/v1/videos/advanced-lip-sync'&&request.method==='POST')return Response.json(task('lip'))
 if(url.pathname==='/v1/videos/advanced-lip-sync/lip')return Response.json(task('lip','succeed'))
 throw Error('Unexpected fixture request; no network fallback')
}}]}
const mf=new Miniflare(convertV4MiniflareOptions?convertV4MiniflareOptions(options):options)
try{
 console.log('Running provider fixture in workerd.');
 const result=await (await mf.dispatchFetch('https://fixture.local/')).json()
 console.log(JSON.stringify({...result,interceptedRequests:calls.length,liveOutboundRequests:0},null,2))
 assert.match(result.badReceiverError,/Illegal invocation|incorrect.*this/i,'Negative control must reproduce Workers receiver restriction')
 assert.deepEqual(result.errors,[],'Default provider transports must work in workerd')
 assert.equal(result.silent.removedAudioTracks,1);assert.equal(result.silent.hasAudio,false);assert.equal(result.silent.duration,4)
 assert.equal(result.finishing.finalDuration,2.5);assert.equal(result.finishing.audioDuration,2.5);assert.equal(result.finishing.removedTailSeconds,1.5)
 assert.equal(result.voice.bytes,frames.length);assert.equal(result.voice.words,2);assert.ok(result.voice.duration>4.9&&result.voice.duration<5)
 assert.equal(result.video.status,'completed');assert.equal(result.video.url,'https://p1-kling.klingai.com/lip.mp4')
 assert.equal(result.avatar.status,'completed');assert.equal(result.avatarSupport.queryAccessible,true);assert.equal(result.native.status,'completed');assert.equal(calls.length,11,'All ElevenLabs and Kling requests are local fixtures')
 console.log('PASS: Workers default transports, all requests locally intercepted, zero provider network calls.')
}finally{await mf.dispose()}

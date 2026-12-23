import {
 isKlingV4Model, klingVideoMethod, resolveKlingMotionModel, isKlingNativeLanguage, klingSpeechFunding, klingRecordingFunding, klingEstimate, klingAvatarFunding, KLING_NATIVE_MODEL,
 type KlingPackReadiness, type KlingSpeech, type SpeechMethodAccess, type SpeechMethods, type SpeechVideoRoute,
} from '../../src/shared/kling-model'
import { finishSilentMp4, MAX_SILENT_FINISH_BYTES } from './silent-media'
import { finishAvatarMp4 } from './avatar-media'
import { mp3PlaybackDuration } from '../../src/domain/providers/elevenlabs/mp3-playback'
import { mp3Duration } from '../../src/domain/providers/elevenlabs/elevenlabs.utils'
import { mediaSha256 } from '../../src/domain/video/video-pipeline.service'
import { videoEligibility } from '../../src/shared/video-eligibility'
import { parseServerEnv, type ServerEnv } from '../../src/config/env.schema'
import { OpenAISpeechProvider } from '../../src/domain/providers/openai/openai-speech.provider'
import { ElevenLabsProvider } from '../../src/domain/providers/elevenlabs/elevenlabs.provider'
import { KlingProvider } from '../../src/domain/providers/kling/kling.provider'
import { OpenAIKlingMotionPromptProvider } from '../../src/domain/providers/kling/kling-motion-prompt.provider'
import { VideoPipelineService, VideoStorageUnavailable, type Generation, type Table, type PipelineRepository, type PipelineMedia } from '../../src/domain/video/video-pipeline.service'
import { DEFAULT_MOTION_DIRECTION_PROMPT, DEFAULT_MOTION_NEGATIVE_PROMPT, KLING_MOTION_CFG_SCALE, KLING_MOTION_MODE, isKlingAudioDurationError, VIDEO_OUTPUT_VALIDATION_ERROR, isElevenLabsVoice, isRecoverableAvatarFinish, isRecoverableSilentFinish, type Phase2State, type VoiceGeneration, type VideoJob, type VideoRoute, type VoiceProviderName } from '../../src/shared/phase2'
import type { Phase1Generation, Phase1Project } from '../../src/shared/phase1'
import { IMAGE_FORMATS } from '../../src/shared/image'
import { CloudStore } from './store'
import { imageDimensions, mp4Metadata } from './media'
import type { Env } from './types'

export function phase2MediaResult<T extends Generation>(job:T):T {
 if(job.mock)return job
 if('audioKey' in job&&job.audioKey)return {...job,audioUrl:'/api/voiceover/'+job.id+'/audio'}
 if('finalKey' in job&&job.finalKey&&job.status==='completed')return {...job,finalUrl:'/api/video/'+job.id+'/final'}
 return job
}
export class PipelineError extends Error { constructor(message:string,readonly status=400){super(message)} }
export class Phase2Store implements PipelineRepository {
 constructor(readonly store:CloudStore){}
 async get<T extends Generation>(table:Table,id:string):Promise<T> {
  const row=await this.store.env.DB.prepare('SELECT value FROM '+table+' WHERE owner=? AND id=?').bind(this.store.owner,id).first<{value:string}>()
  if(!row)throw new PipelineError('This generation is unavailable in your account.',404)
  return JSON.parse(row.value)
 }
 async compareAndSwap<T extends Generation>(table:Table,old:T,next:T):Promise<boolean> {
  const r=await this.store.env.DB.prepare('UPDATE '+table+' SET value=?,status=?,revision=? WHERE owner=? AND id=? AND revision=?').bind(JSON.stringify(next),next.status,next.revision,this.store.owner,old.id,old.revision).run()
  return !!r.meta.changes
 }
 async list<T extends Generation>(table:Table,projectId:string):Promise<T[]> {
  const r=await this.store.env.DB.prepare('SELECT value FROM '+table+' WHERE owner=? AND project_id=? ORDER BY created_at DESC LIMIT 100').bind(this.store.owner,projectId).all<{value:string}>()
  return r.results.map(v=>JSON.parse(v.value))
 }
 async insert<T extends Generation>(table:Table,job:T):Promise<T> {
  try {
   await this.store.env.DB.prepare('INSERT INTO '+table+'(owner,id,project_id,request_id,status,revision,value,created_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(owner,request_id) DO NOTHING').bind(this.store.owner,job.id,job.projectId,job.requestId,job.status,job.revision,JSON.stringify(job),job.createdAt).run()
  }catch{throw new PipelineError('This project already has an active generation, or storage is unavailable. Refresh status before trying again.',409)}
  const r=await this.store.env.DB.prepare('SELECT value FROM '+table+' WHERE owner=? AND request_id=?').bind(this.store.owner,job.requestId).first<{value:string}>()
  if(!r)throw new PipelineError('The request could not be saved. No paid task was submitted.',503)
  const old:T=JSON.parse(r.value)
  if(old.fingerprint!==job.fingerprint||old.projectId!==job.projectId)throw new PipelineError('This request ID was already used with different inputs.',409)
  return old
 }
 async project(id:string):Promise<Phase1Project>{
  const p=await this.store.get<Phase1Project>('phase1_projects',id)
  if(!p)throw new PipelineError('Save a creative brief in this account first.',404)
  return p
 }
 async image(id:string):Promise<Phase1Generation> {
  const r=await this.store.env.DB.prepare('SELECT value FROM synapse_generations WHERE owner=? AND id=?').bind(this.store.owner,id).first<{value:string}>()
  if(!r)throw new PipelineError('This image is unavailable in your account.',404)
  return JSON.parse(r.value)
 }
}
export function validateKlingOutput(metadata:ReturnType<typeof mp4Metadata>,expected:{duration:number;hasAudio:boolean;ratio:VideoJob['ratio'];minimumLongEdge?:number;minimumShortEdge?:number;nativeSpeech?:boolean}) {
 const [ratioWidth,ratioHeight]=expected.ratio.split(':').map(Number),aspect=ratioWidth/ratioHeight
 if(Math.abs(metadata.duration-expected.duration)>0.3)throw Error('Kling returned '+metadata.duration.toFixed(2)+'s; the requested video is '+expected.duration+'s (±0.30s).')
 if(!Number.isFinite(aspect)||Math.abs(metadata.width/metadata.height-aspect)>0.015)throw Error('Kling returned '+metadata.width+'×'+metadata.height+'; the saved image uses '+expected.ratio+' framing.')
 if(Math.max(metadata.width,metadata.height)<(expected.minimumLongEdge??720))throw Error('Kling returned '+metadata.width+'×'+metadata.height+'; 720p mode requires at least 720 pixels on the long edge.')
 if(expected.minimumShortEdge&&Math.min(metadata.width,metadata.height)<expected.minimumShortEdge)throw Error('Kling image-to-video returned '+metadata.width+'×'+metadata.height+'; the 720p clip requires at least 720 pixels on the short edge.')
 if(metadata.hasAudio!==expected.hasAudio){
  if(expected.nativeSpeech)throw Error('Kling returned a video without an audio track. It was not selected as a speech result.')
  throw Error(expected.hasAudio?'The Kling lip-sync MP4 has no audio track.':'Kling added native audio to the silent motion MP4.')
 }
}
export function pipelineMedia(store:CloudStore,transport:typeof fetch=fetch):PipelineMedia {
 return {
  async read(key) { if(!key.startsWith(store.owner+'/'))throw new PipelineError('Media unavailable.',404);const object=await store.env.MEDIA.get(key);if(!object||object.size>8*1024*1024)throw Error('Required image or audio is missing or too large.');return new Uint8Array(await object.arrayBuffer()) },
  async put(key,bytes,mime) { if(!key.startsWith(store.owner+'/'))throw Error('Invalid storage owner.');await store.env.MEDIA.put(key,bytes,{httpMetadata:{contentType:mime},customMetadata:{filename:key.split('/').at(-1)!}}) },
  async storeProviderVideo(address,key) {
   if(!key.startsWith(store.owner+'/projects/'))throw Error('Invalid storage owner.')
   const url=new URL(address)
   if(url.protocol!=='https:'||url.username||url.password||url.port||!['klingai.com','kling.ai','ksyuncdn.com','ks-cdn.com'].some(h=>url.hostname===h||url.hostname.endsWith('.'+h)))throw Error('Kling returned an unrecognized media host.')
   const r=await transport(url,{redirect:'manual',signal:AbortSignal.timeout(25000)})
   const mime=r.headers.get('content-type')?.split(';')[0],size=Number(r.headers.get('content-length'))
   if(!r.ok||!r.body||!['video/mp4','application/octet-stream'].includes(mime||'')||!Number.isSafeInteger(size)||size<16||size>32*1024*1024)throw Error('Kling returned an unreadable MP4 or exceeded the 32 MB finishing limit. No paid retry was made.')
   await store.env.MEDIA.put(key,r.body as any,{httpMetadata:{contentType:'video/mp4'},customMetadata:{filename:key.split('/').at(-1)!}})
  },
  async finishSilentVideo(sourceKey,finalKey,expected) {
   if(!sourceKey.startsWith(store.owner+'/projects/')||!finalKey.startsWith(store.owner+'/projects/')||sourceKey===finalKey)throw Error('Invalid silent artifact selection.')
   const source=await store.env.MEDIA.get(sourceKey)
   if(!source||source.size<32||source.size>MAX_SILENT_FINISH_BYTES)throw Error('The saved image-to-video output is missing or exceeds the 32 MB finishing limit.')
   const result=finishSilentMp4(new Uint8Array(await source.arrayBuffer()))
   validateKlingOutput(mp4Metadata(result.bytes),{...expected,hasAudio:false,minimumShortEdge:720})
   await store.env.MEDIA.put(finalKey,result.bytes,{httpMetadata:{contentType:'video/mp4'},customMetadata:{filename:'synapse-silent.mp4',sourceKey}})
   return {removedAudioTracks:result.removedAudioTracks}
  },
  async finishAvatarVideo(sourceKey,finalKey,expected) {
   if(!sourceKey.startsWith(store.owner+'/projects/')||!finalKey.startsWith(store.owner+'/projects/')||sourceKey===finalKey)throw Error('Invalid Avatar artifact selection.')
   const source=await store.env.MEDIA.get(sourceKey)
   if(!source||source.size<16||source.size>32*1024*1024)throw Error('The saved Avatar output is missing or exceeds the 32 MB finishing limit.')
   const result=finishAvatarMp4(new Uint8Array(await source.arrayBuffer()),expected.duration)
   validateKlingOutput(mp4Metadata(result.bytes),{duration:expected.duration,hasAudio:true,ratio:expected.ratio,minimumLongEdge:0})
   await store.env.MEDIA.put(finalKey,result.bytes,{httpMetadata:{contentType:'video/mp4'},customMetadata:{filename:'synapse-avatar.mp4',sourceKey}})
   const {bytes,...details}=result
   return details
  },
  async copyVideo(address,key,expected) {
   const url=new URL(address)
   const allowed=['klingai.com','kling.ai','ksyuncdn.com','ks-cdn.com']
   if(url.protocol!=='https:'||url.username||url.password||url.port||!allowed.some(h=>url.hostname===h||url.hostname.endsWith('.'+h)))throw Error('Unrecognized video download host: '+url.hostname)
   const r=await transport(url,{redirect:'manual',signal:AbortSignal.timeout(25000)}).catch(()=>{throw new VideoStorageUnavailable('The Kling MP4 download could not connect.')})
   if(r.status===429||r.status>=500||[401,403,404].includes(r.status))throw new VideoStorageUnavailable('The Kling MP4 download returned HTTP '+r.status+'.')
   const mime=r.headers.get('content-type')?.split(';')[0],size=Number(r.headers.get('content-length'))
   if(!r.ok||!r.body||!['video/mp4','application/octet-stream'].includes(mime||'')||!Number.isSafeInteger(size)||size<16||size>100*1024*1024)throw Error('Kling returned an unreadable or oversized MP4. The result was not marked complete.')
   if(!key.startsWith(store.owner+'/'))throw Error('Invalid storage owner.')
   await store.env.MEDIA.put(key,r.body as any,{httpMetadata:{contentType:'video/mp4'},customMetadata:{filename:key.split('/').at(-1)!}}).catch(()=>{throw new VideoStorageUnavailable('R2 could not save the existing Kling MP4.')})
   const length=Math.min(size,1024*1024)
   const first=await store.env.MEDIA.get(key,{range:{offset:0,length}})
   if(!first)throw Error('The MP4 was not retained in R2.')
   let metadata
   try{metadata=mp4Metadata(new Uint8Array(await first.arrayBuffer()))}catch{
    const last=await store.env.MEDIA.get(key,{range:{offset:size-length,length}})
    if(!last)throw Error('The stored MP4 metadata is missing.')
    metadata=mp4Metadata(new Uint8Array(await last.arrayBuffer()))
   }
   validateKlingOutput(metadata,expected)

  }
 }
}
export function phase2Service(store:CloudStore) {
 const config=parseServerEnv(store.env)
 // Mocks never construct live providers or call fetch, even with live credentials present.
 const unused=async()=>{throw Error('Mock mode must not call a provider.')}
 const elevenLabs=new ElevenLabsProvider({apiKey:config.ELEVENLABS_API_KEY||'',model:config.ELEVENLABS_MODEL,defaultVoiceId:config.ELEVENLABS_DEFAULT_VOICE_ID})
 const openAiVoice=new OpenAISpeechProvider({apiKey:config.OPENAI_API_KEY||'',model:config.OPENAI_TTS_MODEL,voice:config.OPENAI_TTS_VOICE})
 const voice=config.USE_MOCK_ETAPE_2?{generate:unused}:{generate:(request:Parameters<ElevenLabsProvider['generate']>[0])=>request.provider==='openai'?openAiVoice.generate(request):elevenLabs.generate(request)}
 const video=config.USE_MOCK_ETAPE_2?{generate:unused,getStatus:unused,identifyFace:unused,lipSync:unused,lipStatus:unused}:new KlingProvider({apiKey:config.KLING_API_KEY||'',baseUrl:config.KLING_BASE_URL,resolution:config.KLING_VIDEO_RESOLUTION})
 const motionPrompts=config.USE_MOCK_ETAPE_2?{generate:unused}:new OpenAIKlingMotionPromptProvider({apiKey:config.OPENAI_API_KEY||'',model:config.THINKER_MODEL})
 // Existing live jobs cannot bypass a newly enabled mock safety switch.
 const repo=new Phase2Store(store),service=new VideoPipelineService(repo,pipelineMedia(store),voice,video,motionPrompts)
 return {repo,service,config}
}
async function hash(value:unknown){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('')}
export async function startVoice(store:CloudStore,input:{projectId:string;script:string;language:VoiceGeneration['language'];provider?:VoiceProviderName;voiceId?:string;requestId?:string}) {
 const {repo,config}=phase2Service(store),project=await repo.project(input.projectId)
 if(!project.latestThinkerId)throw new PipelineError('Generate and approve a script before generating voice.')
 if(project.brief.language!==input.language)throw new PipelineError('Use the language selected in this project.')
 const provider=input.provider||'elevenlabs'
 if(provider==='openai'&&input.voiceId)throw new PipelineError('Use the workspace OpenAI voice. Custom voice IDs apply to ElevenLabs.')
 if(!config.USE_MOCK_ETAPE_2&&provider==='openai'&&!config.OPENAI_API_KEY)throw new PipelineError('Configure a valid OPENAI_API_KEY before generating OpenAI voice.',503)
 if(!config.USE_MOCK_ETAPE_2&&provider==='elevenlabs'&&(!config.ELEVENLABS_API_KEY||!(input.voiceId||config.ELEVENLABS_DEFAULT_VOICE_ID)))throw new PipelineError('Configure ELEVENLABS_API_KEY and ELEVENLABS_DEFAULT_VOICE_ID in Cloudflare, or select OpenAI.',503)
 const voiceId=provider==='openai'?config.OPENAI_TTS_VOICE:input.voiceId||config.ELEVENLABS_DEFAULT_VOICE_ID
 const model=provider==='openai'?config.OPENAI_TTS_MODEL:config.ELEVENLABS_MODEL
 const fingerprint=await hash({...input,provider:provider==='openai'?provider:undefined,requestId:undefined,voiceId,target:project.brief.duration,model,mock:config.USE_MOCK_ETAPE_2}),stamp=new Date().toISOString()
 const job:VoiceGeneration={id:crypto.randomUUID(),owner:store.owner,projectId:project.id,requestId:input.requestId||fingerprint,fingerprint,revision:0,leaseUntil:0,createdAt:stamp,updatedAt:stamp,mock:config.USE_MOCK_ETAPE_2,error:null,status:'queued',script:input.script,language:input.language,voiceId,targetDuration:project.brief.duration,wordTimestamps:[],provider,model}
 return phase2MediaResult(await repo.insert('voiceover_generations',job))
}
function avatarMethodAccess(store:CloudStore,config:ServerEnv):SpeechMethodAccess {
 if(!config.SYNAPSE_KLING_AVATAR_ENABLED)return {status:'disabled',reason:'Kling Avatar is disabled for this workspace.'}
 if(!config.USE_MOCK_ETAPE_2&&store.env.SYNAPSE_ENABLE_GENERATION==='false')return {status:'disabled',reason:'Generation is disabled for this workspace.'}
 if(!config.USE_MOCK_ETAPE_2&&!config.KLING_API_KEY)return {status:'disabled',reason:'Kling is not configured. Add KLING_API_KEY to the production Worker.'}
 return {status:'ready'}
}

async function speechMethodsFor(store:CloudStore,config:ServerEnv):Promise<SpeechMethods> {
 const rejections=new Map<string,string>()
 if(!config.USE_MOCK_ETAPE_2){
  const result=await store.env.DB.prepare(
   "SELECT COALESCE(json_extract(value,'$.route'),'legacy_lipsync') AS route, MAX(COALESCE(json_extract(value,'$.updatedAt'),created_at)) AS rejectedAt " +
   "FROM video_jobs WHERE owner=? AND status='failed' AND json_extract(value,'$.mock')=0 " +
   "AND COALESCE(json_extract(value,'$.route'),'legacy_lipsync') IN ('kling_native','legacy_lipsync') " +
   "AND (json_extract(value,'$.error') LIKE '%(1102)%' OR json_extract(value,'$.error') LIKE '%Account balance not enough%') GROUP BY route"
  ).bind(store.owner).all<{route:string;rejectedAt:string}>()
  for(const {route,rejectedAt} of result.results)rejections.set(route,rejectedAt)
 }
 function access(route:SpeechVideoRoute,enabled:boolean,confirmedAt?:string):SpeechMethodAccess {
  const label=klingVideoMethod(route).label
  const rejection=rejections.get(route)
  const confirmation=confirmedAt?Date.parse(confirmedAt):NaN
  const confirmed=Number.isFinite(confirmation) && confirmation<=Date.now() &&
   (!rejection||confirmation>Date.parse(rejection))
  if(rejection&&!confirmed){
   return {status:'rejected',reason:'Kling rejected credits for '+label+' (1102). Verify funding for this method in Kling and have the workspace owner confirm eligibility before submitting again.'}
  }
  if(!enabled)return {status:'disabled',reason:label+' is disabled for this workspace.'}
  if(!config.USE_MOCK_ETAPE_2&&store.env.SYNAPSE_ENABLE_GENERATION==='false')return {status:'disabled',reason:'Generation is disabled for this workspace.'}
  if(route!=='kling_native'&&!config.USE_MOCK_ETAPE_2&&!confirmed){
   return {status:'unverified',reason:'Credit eligibility for '+label+' is unverified. This method requires explicit workspace confirmation.'}
  }
  return {status:'ready'}
 }
 const selection=resolveKlingMotionModel(config.SYNAPSE_KLING_MODEL)
 let native=access('kling_native',true,config.SYNAPSE_KLING_NATIVE_CONFIRMED_AT)
 if(selection.model!==KLING_NATIVE_MODEL){
  native={status:'disabled',reason:'Kling native speech requires SYNAPSE_KLING_MODEL=kling-4.0 in Cloudflare. The current setting cannot be used for this method.'}
 }
 return {
  kling_lipsync: selection.model!==KLING_NATIVE_MODEL
   ? {status:'disabled',reason:'Select kling-4.0 in the Worker configuration for this method.'}
   : !config.USE_MOCK_ETAPE_2&&(!config.KLING_API_KEY||store.env.SYNAPSE_ENABLE_GENERATION==='false')
    ? {status:'disabled',reason:!config.KLING_API_KEY?'Configure Kling before generating footage.':'Generation is disabled for this workspace.'}
    : {status:'ready'},
  kling_native:native,
  avatar:avatarMethodAccess(store,config),
  legacy_lipsync:access('legacy_lipsync',config.SYNAPSE_KLING_LEGACY_ENABLED,config.SYNAPSE_KLING_LEGACY_CONFIRMED_AT),
 }
}

export async function startVideo(store:CloudStore,input:{projectId:string;imageGenerationId:string;voiceoverGenerationId?:string;route:VideoRoute;motionModel?:VideoJob['motionModel'];approvedScript?:string;unverifiedLipSyncEstimate?:number;avatarAttemptApproved?:true;duration?:number;motionPrompt?:string;negativePrompt?:string;requestId?:string}) {
 const {repo,config}=phase2Service(store),project=await repo.project(input.projectId),image=await repo.image(input.imageGenerationId),voice=input.voiceoverGenerationId?await repo.get<VoiceGeneration>('voiceover_generations',input.voiceoverGenerationId):undefined
 const {route}=input
 if(!route)throw new PipelineError('Choose a video method before generating.',400)
 const selection=resolveKlingMotionModel(config.SYNAPSE_KLING_MODEL)
 if(route==='broll'&&selection.error)throw new PipelineError(selection.error,503)
 const native=route==='kling_native',recordingMode=route==='kling_lipsync'
 if(route!=='broll'){
  const access=route==='avatar'?avatarMethodAccess(store,config):(await speechMethodsFor(store,config))[route]
  if(access.status!=='ready')throw new PipelineError(access.reason!,access.status==='rejected'?402:403)
 }
 const motionModel=route==='broll'?selection.model!:(native||recordingMode)?KLING_NATIVE_MODEL:undefined
 if(input.motionModel && input.motionModel!==motionModel)throw new PipelineError('The configured Kling model changed. Refresh Video to review it before generating; no task was submitted.',409)
 if(native&&input.voiceoverGenerationId)throw new PipelineError('Kling native speech uses the approved script. Remove the separate voice recording.')
 if((route==='avatar'||recordingMode)&&(!voice||!isElevenLabsVoice(voice)))throw new PipelineError('Choose the saved ElevenLabs recording for this project.')
 let audioBytes:Uint8Array|undefined,imageBytes:Uint8Array|undefined
 if((route==='avatar'||recordingMode)&&!config.USE_MOCK_ETAPE_2&&voice?.audioKey){audioBytes=await pipelineMedia(store).read(voice.audioKey);const measured=mp3Duration(audioBytes);if(Math.abs(measured-(voice.durationSeconds??0))>0.05)throw new PipelineError('Saved voice duration conflicts with the MP3. Refresh audio metadata before submitting.');voice.durationSeconds=mp3PlaybackDuration(audioBytes);imageBytes=await pipelineMedia(store).read(store.key(image.assetId!));const dimensions=imageDimensions(imageBytes);if(!['image/jpeg','image/png'].includes(dimensions.mime)||Math.min(dimensions.width,dimensions.height)<300||dimensions.width/dimensions.height<0.4||dimensions.width/dimensions.height>2.5)throw new PipelineError('Kling needs a JPEG or PNG presenter image at least 300 pixels on each side, with aspect ratio between 1:2.5 and 2.5:1.')}
 const motionPrompt=input.motionPrompt?.trim()||DEFAULT_MOTION_DIRECTION_PROMPT,negativePrompt=input.negativePrompt?.trim()||DEFAULT_MOTION_NEGATIVE_PROMPT
 const eligibility=videoEligibility({projectId:project.id,duration:input.duration??(native?project.brief.duration:undefined),language:project.brief.language,mock:config.USE_MOCK_ETAPE_2,klingConfigured:!!config.KLING_API_KEY,image,voices:voice?[voice]:[],route,avatarEnabled:config.SYNAPSE_KLING_AVATAR_ENABLED,allowSimulation:config.USE_MOCK_ETAPE_2})
 if(!eligibility.ready)throw new PipelineError(eligibility.reason!,!config.USE_MOCK_ETAPE_2&&!config.KLING_API_KEY?503:400)
 let speech:KlingSpeech|undefined
 if(native){
  const script=input.approvedScript
  if(!script?.trim()||!isKlingNativeLanguage(project.brief.language))throw new PipelineError('Review and approve the spoken script before generating.')
  speech={script,language:project.brief.language}
 }
 if(!config.USE_MOCK_ETAPE_2){
  const [frame,audio]=await Promise.all([store.env.MEDIA.head(store.key(image.assetId!)),route==='broll'||native?Promise.resolve({size:0}):store.env.MEDIA.head(voice!.audioKey!)])
  if(!frame)throw new PipelineError('The generated image file is missing from R2. Choose a saved image before generating video.')
  if(!audio)throw new PipelineError('The successful voice MP3 is missing from R2. Refresh or choose another saved voice.')
  if(frame.size>5*1024*1024||audio.size>5*1024*1024)throw new PipelineError('Kling requires the first frame and audio to be no larger than 5 MB each.')
  if(motionModel){
   const frameBytes=await pipelineMedia(store).read(store.key(image.assetId!))
   if(native)imageBytes=frameBytes
   const dimensions=imageDimensions(frameBytes)
   const aspect=dimensions.width/dimensions.height
   if(!['image/jpeg','image/png'].includes(dimensions.mime)||Math.min(dimensions.width,dimensions.height)<300||aspect<0.4||aspect>2.5)throw new PipelineError('Kling image-to-video requires a saved PNG or JPEG at least 300 pixels on each side and between 2:5 and 5:2.')
  }
 }
 const sourceAudioSha256=audioBytes?await mediaSha256(audioBytes):undefined,sourceImageSha256=imageBytes?await mediaSha256(imageBytes):undefined
 const fingerprint=await hash({...input,requestId:undefined,avatarAttemptApproved:undefined,unverifiedLipSyncEstimate:undefined,route:route==='legacy_lipsync'?undefined:route,sourceAudioSha256,sourceImageSha256,motionModel,speech,motionPrompt,negativePrompt,duration:eligibility.duration,resolution:config.KLING_VIDEO_RESOLUTION,mock:config.USE_MOCK_ETAPE_2}),stamp=new Date().toISOString()
 // A prior explicit Generate Video click may have paid for motion before the
 // old 720p validator rejected Kling's valid aspect-ratio-specific dimensions.
 // On a new explicit click, resume that same motion task only; never resubmit it.
 const priorJobs=await repo.list<VideoJob>('video_jobs',project.id)
 const sameRequest=priorJobs.find(v=>v.fingerprint===fingerprint&&v.status!=='failed'&&v.status!=='completed')
 if(sameRequest)return phase2MediaResult(sameRequest)
 // Only reuse Kling video IDs within the face-recognition API's 30-day window.
 const reusableClip=recordingMode?priorJobs.find(v=>v.owner===store.owner&&v.projectId===project.id&&v.mock===config.USE_MOCK_ETAPE_2&&
  !!v.motionVideoId&&Date.now()-Date.parse(v.motionAttemptedAt??v.createdAt)<30*86400000&&(!v.sourceImageSha256||v.sourceImageSha256===sourceImageSha256)&&
  v.motionModel===KLING_NATIVE_MODEL&&v.imageGenerationId===image.id&&v.imageAssetId===image.assetId&&v.duration===eligibility.duration&&
  v.motionPrompt===motionPrompt&&!!v.motionTaskId&&(v.motionKey||((v.route==='broll'||v.route==='kling_native')&&v.status==='completed'&&v.finalKey))):undefined
 const clipKey=reusableClip?.motionKey||reusableClip?.finalKey
 const reuse=!!clipKey&&clipKey.startsWith(store.owner+'/projects/'+project.id+'/video/')&&!!await store.env.MEDIA.head(clipKey)
 if(native||recordingMode||route==='avatar'){
  const replay=input.requestId&&priorJobs.find(v=>v.requestId===input.requestId)
  if(replay){
   if(replay.fingerprint!==fingerprint)throw new PipelineError('This request ID was already used with different inputs.',409)
   return phase2MediaResult(replay)
  }
  if(priorJobs.some(v=>v.status!=='failed'&&v.status!=='completed'))throw new PipelineError('This project already has a video in progress. Check its status.',409)
  if(!config.USE_MOCK_ETAPE_2){
   const report=await klingPackReadiness(store)
   const funding=recordingMode?klingRecordingFunding(report,eligibility.duration,reuse):native?klingSpeechFunding(report,eligibility.duration):klingAvatarFunding(report,eligibility.duration)
   const maxEstimate=input.unverifiedLipSyncEstimate
   if(recordingMode&&maxEstimate!==undefined&&klingEstimate(eligibility.duration,true,reuse).total>maxEstimate){
    throw new PipelineError('The estimated Kling cost increased. Refresh Video to review the estimate before trying again.',409)
   }
   const approvedUnverifiedAttempt=funding.status==='unverified'&&(
    (route==='avatar'&&input.avatarAttemptApproved===true)||
    (recordingMode&&funding.canTryLipSyncOnce&&maxEstimate!==undefined&&!!input.requestId)
   )
   if(funding.status!=='ready'&&!approvedUnverifiedAttempt){
    const message=route==='avatar'&&funding.status==='unverified'
     ? funding.reason+' Refresh Video and choose Try Avatar once to approve a manual attempt.'
     : funding.canTryLipSyncOnce?funding.reason+' Review the estimate and choose Try Kling Lip Sync once.':funding.reason
    throw new PipelineError(message,funding.status==='insufficient'?402:(route==='avatar'||funding.canTryLipSyncOnce)?409:503)
   }
  }
 }
 const retryableLip=route==='legacy_lipsync'&&priorJobs.find(v=>v.fingerprint===fingerprint&&v.status==='failed'&&isKlingAudioDurationError(v.error)&&!!v.lipAttemptedAt&&!!v.lipTaskId&&!!v.motionKey&&!!v.motionVideoId&&!!v.faceSessionId&&!!v.faceId)
 if(retryableLip){
  // This is a new explicit user-authorized lip-sync attempt, reusing saved
  // motion and face data. Never buy another image-to-video task for this fix.
  const retry:VideoJob={...retryableLip,id:crypto.randomUUID(),requestId:input.requestId||crypto.randomUUID(),revision:0,leaseUntil:0,createdAt:stamp,updatedAt:stamp,status:'motion_ready',lipAttemptedAt:undefined,lipTaskId:undefined,finalKey:undefined,finalUrl:undefined,error:null,nextPoll:0}
  return phase2MediaResult(await repo.insert('video_jobs',retry))
 }
 const recoverable=priorJobs.find(v=>v.fingerprint===fingerprint&&v.status==='failed'&&v.error===VIDEO_OUTPUT_VALIDATION_ERROR&&!!v.motionAttemptedAt&&!!v.motionTaskId&&!v.lipAttemptedAt)
 if(recoverable){
  const motionKey=store.owner+'/projects/'+project.id+'/video/motion/'+recoverable.id+'.mp4'
  if(await store.env.MEDIA.head(motionKey)){
   const resumed:VideoJob={...recoverable,status:'generating_motion',motionKey,error:null,leaseUntil:0,nextPoll:0,revision:recoverable.revision+1,updatedAt:stamp}
   if(await repo.compareAndSwap('video_jobs',recoverable,resumed))return phase2MediaResult(resumed)
   const latest=await repo.get<VideoJob>('video_jobs',recoverable.id)
   if(latest.status!=='failed')return phase2MediaResult(latest)
   throw new PipelineError('The saved Kling motion changed while resuming. Refresh status before clicking again.',409)
  }
 }
 const job:VideoJob={id:crypto.randomUUID(),owner:store.owner,projectId:project.id,requestId:input.requestId||fingerprint,fingerprint,revision:0,leaseUntil:0,createdAt:stamp,updatedAt:stamp,mock:config.USE_MOCK_ETAPE_2,error:null,status:reuse?'motion_ready':'queued',...(reuse?{sourceMotionJobId:reusableClip!.id,motionKey:clipKey,motionTaskId:reusableClip!.motionTaskId,motionVideoId:reusableClip!.motionVideoId,motionAttemptedAt:reusableClip!.motionAttemptedAt??reusableClip!.createdAt}:{}),route,motionModel,configuredMotionModel:motionModel?(config.SYNAPSE_KLING_MODEL??motionModel):undefined,providerEndpoint:klingVideoMethod(route,motionModel).endpoint!,speech,sourceAudioKey:(route==='avatar'||recordingMode)?voice?.audioKey:undefined,sourceAudioSha256,sourceImageSha256,measuredAudioDuration:(route==='avatar'||recordingMode)?voice?.durationSeconds:undefined,imageGenerationId:image.id,voiceoverGenerationId:voice?.id||'',imageAssetId:image.assetId!,motionPrompt,negativePrompt,motionPromptPlan:{prompt:motionPrompt,negative_prompt:negativePrompt,cfg_scale:KLING_MOTION_CFG_SCALE,mode:KLING_MOTION_MODE},motionPromptInput:project.brief.creativeRequest.trim(),duration:eligibility.duration,ratio:IMAGE_FORMATS.find(f=>f.id===image.brief.format)!.ratio as VideoJob['ratio'],resolution:route==='avatar'?'provider_default':'720p',nextPoll:0}
 return phase2MediaResult(await repo.insert('video_jobs',job))
}
export async function phase2State(store:CloudStore,projectId:string):Promise<Phase2State>{
 const {repo,config}=phase2Service(store),project=await repo.project(projectId),selection=resolveKlingMotionModel(config.SYNAPSE_KLING_MODEL)
 const {kling_native,kling_lipsync}=await speechMethodsFor(store,config)
 return {speechMethods:{kling_native,kling_lipsync},brollModel:selection.model,brollModelError:selection.error,avatarEnabled:config.SYNAPSE_KLING_AVATAR_ENABLED,projectDuration:project.brief.duration,projectLanguage:project.brief.language,mock:config.USE_MOCK_ETAPE_2,openAiVoiceConfigured:!!config.OPENAI_API_KEY,voiceProviderConfigured:!!config.ELEVENLABS_API_KEY,defaultVoiceConfigured:!!config.ELEVENLABS_DEFAULT_VOICE_ID,voiceConfigured:config.USE_MOCK_ETAPE_2||!!(config.ELEVENLABS_API_KEY&&config.ELEVENLABS_DEFAULT_VOICE_ID),videoConfigured:config.USE_MOCK_ETAPE_2||!!config.KLING_API_KEY,motionPromptConfigured:config.USE_MOCK_ETAPE_2||!!config.OPENAI_API_KEY,voices:(await repo.list<VoiceGeneration>('voiceover_generations',projectId)).map(phase2MediaResult),videos:(await repo.list<VideoJob>('video_jobs',projectId)).map(phase2MediaResult)}
}
export async function advancePhase2(store:CloudStore,type:'voice'|'video',id:string) {
 const {repo,service,config}=phase2Service(store)
 const job=await repo.get(type==='voice'?'voiceover_generations':'video_jobs',id)
 // Never turn a persisted mock job into a real one, or continue live tasks while disabled.
 if(!job.mock&&config.USE_MOCK_ETAPE_2)return phase2MediaResult(job)
 if(type==='video'&&['kling_lipsync','kling_native'].includes((job as VideoJob).route??'')&&!job.mock&&store.env.SYNAPSE_ENABLE_GENERATION==='false')return phase2MediaResult(job)
 if(type==='video'&&(job as VideoJob).route==='avatar'&&!(job as VideoJob).avatarAttemptedAt){
  if(!config.SYNAPSE_KLING_AVATAR_ENABLED)return phase2MediaResult(job)
  if(!job.mock){
   const access=avatarMethodAccess(store,config)
   if(access.status!=='ready'){
    const stopped:VideoJob={...job as VideoJob,status:'failed',error:access.reason||'Kling Avatar is unavailable.',updatedAt:new Date().toISOString(),revision:job.revision+1,nextPoll:0,leaseUntil:0}
    return phase2MediaResult(await repo.compareAndSwap('video_jobs',job,stopped)?stopped:await repo.get('video_jobs',id))
   }
  }
 }
 return phase2MediaResult(await (type==='voice'?service.advanceVoice(id):service.advanceVideo(id)))
}
export async function scheduledPhase2(env:Env) {
 // Only records created by an explicit authenticated POST can enter this queue.
 for(const table of ['voiceover_generations','video_jobs'] as const){
  const rows=await env.DB.prepare("SELECT owner,id FROM "+table+" WHERE status NOT IN ('completed','failed') ORDER BY created_at LIMIT 1").all<{owner:string;id:string}>()
  for(const row of rows.results)await advancePhase2(new CloudStore(env,row.owner),table==='voiceover_generations'?'voice':'video',row.id)
 }
}

export async function avatarReadiness(store:CloudStore){const config=parseServerEnv(store.env);if(config.USE_MOCK_ETAPE_2)return {enabled:config.SYNAPSE_KLING_AVATAR_ENABLED,configured:!!config.KLING_API_KEY,queryAccessible:false,submissionEntitlement:'unverified',reason:'Mock mode: no provider call.'};if(!config.KLING_API_KEY)return {enabled:config.SYNAPSE_KLING_AVATAR_ENABLED,configured:false,queryAccessible:false,submissionEntitlement:'unverified'};try{return {enabled:config.SYNAPSE_KLING_AVATAR_ENABLED,configured:true,...await new KlingProvider({apiKey:config.KLING_API_KEY,baseUrl:config.KLING_BASE_URL,resolution:'720p'}).avatarSupport()}}catch(e){return {enabled:config.SYNAPSE_KLING_AVATAR_ENABLED,configured:true,queryAccessible:false,submissionEntitlement:'unverified',error:e instanceof Error?e.message:'Provider check unavailable.'}}}

export async function klingPackReadiness(store:CloudStore):Promise<KlingPackReadiness>{
 const config=parseServerEnv(store.env)
 if(config.USE_MOCK_ETAPE_2||!config.KLING_API_KEY)return {configured:!!config.KLING_API_KEY,mock:config.USE_MOCK_ETAPE_2,packages:[]}
 try {
  const provider=new KlingProvider({apiKey:config.KLING_API_KEY,baseUrl:config.KLING_BASE_URL,resolution:'720p'})
  const packages=await provider.accountPacks()
  return {configured:true,mock:false,packages}
 }catch(error){return {configured:true,mock:false,error:error instanceof Error?error.message:'Kling account lookup failed.',packages:[]}}
}

/** Explicit, idempotent storage-only recovery. Never creates a provider task. */
export async function finishSavedVideo(store:CloudStore,jobId:string):Promise<VideoJob>{
 const repo=new Phase2Store(store)
 let job=await repo.get<VideoJob>('video_jobs',jobId)
 const avatar=job.route==='avatar',kind=avatar?'Avatar':'image-to-video',taskId=avatar?job.avatarTaskId:job.motionTaskId
 if(job.mock||(!avatar&&(job.route!=='broll'||!isKlingV4Model(job.motionModel))))throw new PipelineError('Only a saved real Avatar or image-to-video result can be finished.',400)
 if(job.status==='completed'||job.status==='saving_video'&&job.providerSourceKey)return phase2MediaResult(job)
 if(!(avatar?isRecoverableAvatarFinish(job):isRecoverableSilentFinish(job)))throw new PipelineError('This job has no recoverable '+kind+' output. No generation was submitted.',409)
 if(job.providerSourceTaskId&&job.providerSourceTaskId!==taskId)throw new PipelineError('The saved provider task does not match this job.',409)
 const root=store.owner+'/projects/'+job.projectId+'/video/',providerSourceKey=root+'provider/'+job.id+'.mp4'
 if(job.providerSourceKey&&job.providerSourceKey!==providerSourceKey)throw new PipelineError('The saved provider file does not belong to this job.',409)
 if((await repo.list<VideoJob>('video_jobs',job.projectId)).some(other=>other.id!==job.id&&!['completed','failed'].includes(other.status)))throw new PipelineError('Another video is still running in this project. Wait for it to finish, then finish this saved video.',409)
 if(job.leaseUntil>Date.now())throw new PipelineError('This saved video is already being prepared. Refresh its status.',409)
 const claimed:VideoJob={...job,leaseUntil:Date.now()+120000,revision:job.revision+1,updatedAt:new Date().toISOString()}
 if(!await repo.compareAndSwap('video_jobs',job,claimed))throw new PipelineError('The video changed while finishing. Refresh its status.',409)
 job=claimed
 try{
  // Preserve old provider output before replacing final/. The lease prevents concurrent recovery from mistaking the finished file for the original.
  if(!job.providerSourceKey&&!await store.env.MEDIA.head(providerSourceKey)){
   if(job.providerSourceAttemptedAt)throw new PipelineError('The provider output was not saved successfully. No provider request was made.',404)
   const original=await store.env.MEDIA.get(root+'final/'+job.id+'.mp4')
   if(!original||original.size<16||original.size>32*1024*1024)throw new PipelineError('No saved '+kind+' MP4 is available to finish. No provider request was made.',404)
   if(!await store.env.MEDIA.head(providerSourceKey))await store.env.MEDIA.put(providerSourceKey,original.body as any,{httpMetadata:{contentType:'video/mp4'},customMetadata:{filename:job.id+'.mp4'}})
  }else if(!await store.env.MEDIA.head(providerSourceKey))throw new PipelineError('The saved '+kind+' MP4 is unavailable. No provider request was made.',404)
  const resumed:VideoJob={...job,status:'saving_video',providerSourceKey,providerSourceTaskId:taskId,error:null,leaseUntil:0,nextPoll:0,revision:job.revision+1,updatedAt:new Date().toISOString()}
  try{if(await repo.compareAndSwap('video_jobs',job,resumed))return phase2MediaResult(resumed)}catch(e){if(e instanceof Error&&/UNIQUE|constraint/i.test(e.message))throw new PipelineError('Another video started in this project. Wait for it to finish, then finish this saved video.',409);throw e}
  const current=await repo.get<VideoJob>('video_jobs',job.id)
  if(['saving_video','completed'].includes(current.status))return phase2MediaResult(current)
  throw new PipelineError('The video changed while finishing. Refresh its status.',409)
 }finally{
  // A storage error may be retried explicitly without retaining a stale recovery lock.
  const current=await repo.get<VideoJob>('video_jobs',job.id)
  if(current.status==='failed'&&current.revision===job.revision)await repo.compareAndSwap('video_jobs',current,{...current,leaseUntil:0,revision:current.revision+1})
 }
}

export const finishSavedAvatar=finishSavedVideo

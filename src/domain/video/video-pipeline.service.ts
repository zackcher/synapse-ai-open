import { isKlingV4Model, KLING_NATIVE_MODEL, KLING_NATIVE_ENDPOINT } from '../../shared/kling-model'
import type { VoiceoverProvider } from '../providers/voiceover.provider'
import { KlingRejectedError, type LipSyncProvider } from '../providers/kling/kling.provider'
import type { KlingMotionPromptProvider } from '../providers/kling/kling-motion-prompt.provider'
import { mp3PlaybackDuration } from '../providers/elevenlabs/mp3-playback'
import { attenuateMp3Gain, durationMismatch } from '../providers/elevenlabs/elevenlabs.utils'
import { AVATAR_PERFORMANCE_PROMPT, isElevenLabsVoice, type VideoJob, type VoiceGeneration, type AvatarVideoFinishing } from '../../shared/phase2'

export type Table='voiceover_generations'|'video_jobs'
export type Generation=VoiceGeneration|VideoJob
export interface PipelineRepository {
 get<T extends Generation>(table:Table,id:string):Promise<T>
 compareAndSwap<T extends Generation>(table:Table,old:T,next:T):Promise<boolean>
}
export class VideoStorageUnavailable extends Error {}
export interface PipelineMedia {
 read(key:string):Promise<Uint8Array>
 put(key:string,bytes:Uint8Array,mime:string):Promise<void>
 storeProviderVideo?(url:string,key:string):Promise<void>
 finishSilentVideo?(sourceKey:string,finalKey:string,expected:{duration:number;ratio:VideoJob['ratio']}):Promise<{removedAudioTracks:number}>
 finishAvatarVideo?(sourceKey:string,finalKey:string,expected:{duration:number;ratio:VideoJob['ratio']}):Promise<AvatarVideoFinishing>
 copyVideo(url:string,key:string,expected:{duration:number;hasAudio:boolean;ratio:VideoJob['ratio'];minimumLongEdge?:number;minimumShortEdge?:number;nativeSpeech?:boolean}):Promise<void>
}
export function bytesBase64(bytes:Uint8Array) {let result='';for(let i=0;i<bytes.length;i+=8192)result+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(result)}
export async function mediaSha256(bytes:Uint8Array){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes as BufferSource)),b=>b.toString(16).padStart(2,'0')).join('')}
export class VideoPipelineService {
 constructor(private repo:PipelineRepository,private media:PipelineMedia,private voice:VoiceoverProvider,private video:LipSyncProvider,private motionPrompts:KlingMotionPromptProvider,private clock:()=>number=Date.now) {}
 private async save<T extends Generation>(table:Table,old:T,patch:Partial<T>):Promise<T> {
  const next={...old,...patch,revision:old.revision+1,updatedAt:new Date(this.clock()).toISOString()}
  if(!await this.repo.compareAndSwap(table,old,next))throw Error('Generation state changed. Refresh its status.')
  return next
 }
 private key(job:Generation,part:string){return job.owner+'/projects/'+job.projectId+'/'+part}
 async advanceVoice(id:string):Promise<VoiceGeneration> {
  let job=await this.repo.get<VoiceGeneration>('voiceover_generations',id)
  if(['completed','failed'].includes(job.status)||job.leaseUntil>this.clock())return job
  if(job.attemptedAt) return this.save('voiceover_generations',job,{status:'failed',error:'Voice submission was interrupted. Check the voice provider’s history before explicitly regenerating. No automatic retry was made.',leaseUntil:0})
  // Persist intent atomically BEFORE any paid HTTP request. An expired intent is never retried.
  try{job=await this.save('voiceover_generations',job,{status:'generating',attemptedAt:new Date(this.clock()).toISOString(),leaseUntil:this.clock()+120000})}catch{return this.repo.get('voiceover_generations',id)}
  try{
   if(job.mock) {
    const words=job.script.trim().split(/\s+/u),step=job.targetDuration/words.length
    return await this.save('voiceover_generations',job,{status:'completed',durationSeconds:job.targetDuration,wordTimestamps:words.map((word,i)=>({word,start:i*step,end:(i+1)*step})),leaseUntil:0,error:null})
   }
   const output=await this.voice.generate({script:job.script,language:job.language,voiceId:job.voiceId,provider:job.provider,model:job.model})
   if(!output.audioBytes?.length)throw Error('Voice generation returned no MP3. Check provider history before regenerating.')
   const audioKey=this.key(job,'voice/'+job.id+'.mp3')
   await this.media.put(audioKey,output.audioBytes,'audio/mpeg')
   const spokenEnd=output.wordTimestamps.at(-1)?.end
   const mismatch=durationMismatch(output.durationSeconds,job.targetDuration)||(spokenEnd!==undefined&&spokenEnd>15?'Spoken audio exceeds Kling’s 15-second maximum. Shorten the script and explicitly regenerate voice.':null)
   return await this.save('voiceover_generations',job,{status:mismatch?'failed':'completed',audioKey,audioUrl:'/api/voiceover/'+job.id+'/audio',durationSeconds:output.durationSeconds,wordTimestamps:output.wordTimestamps,error:mismatch,leaseUntil:0})
  }catch(e){return this.save('voiceover_generations',job,{status:'failed',error:this.safeError(e),leaseUntil:0})}
 }
 private safeError(e:unknown){return e instanceof Error?e.message.slice(0,700):'Generation could not complete. Check provider history before explicitly regenerating.'}
 private async originalRecording(job:VideoJob):Promise<Uint8Array>{
  const voice=await this.repo.get<VoiceGeneration>('voiceover_generations',job.voiceoverGenerationId)
  if(voice.projectId!==job.projectId||voice.owner!==job.owner||voice.status!=='completed'||voice.mock||!isElevenLabsVoice(voice)||!voice.audioKey||voice.audioKey!==job.sourceAudioKey||!job.measuredAudioDuration)throw Error('The selected ElevenLabs recording changed.')
  const audio=await this.media.read(voice.audioKey)
  if(await mediaSha256(audio)!==job.sourceAudioSha256||Math.abs(mp3PlaybackDuration(audio)-job.measuredAudioDuration)>0.001)throw Error('The original recording changed. Review it before generating video.')
  return audio
 }
 private async submitMotion(job:VideoJob,image:Uint8Array):Promise<VideoJob> {
  if(job.motionAttemptedAt)throw Error('Motion submission was interrupted. Check Kling history before explicitly regenerating. No automatic retry was made.')
  if(job.route==='kling_lipsync'){
   if(await mediaSha256(image)!==job.sourceImageSha256)throw Error('The saved presenter image changed.')
   await this.originalRecording(job)
  }
  if(job.route==='kling_native'){
   if(job.motionModel!==KLING_NATIVE_MODEL||job.providerEndpoint!==KLING_NATIVE_ENDPOINT||!job.speech||!job.sourceImageSha256){
    throw Error('Saved Kling 4.0 speech inputs are incomplete. No request was submitted.')
   }
   if(await mediaSha256(image)!==job.sourceImageSha256)throw Error('The saved presenter image changed. Review it before generating.')
  }
  if(!job.motionPromptPlan&&!job.motionModel){
   if(job.motionPromptAttemptedAt)throw Error('Motion prompt generation was interrupted. Check provider history before explicitly regenerating; no automatic retry was made.')
   // Persist intent before the OpenAI call. A later poll must never repeat it.
   job=await this.save('video_jobs',job,{status:'generating_motion',motionPromptAttemptedAt:new Date(this.clock()).toISOString()})
   const promptInput=[job.motionPromptInput?.trim()?`Raw user description: ${job.motionPromptInput.trim()}`:'',`Approved visual motion direction: ${job.motionPrompt}`].filter(Boolean).join('\n')
   const plan=await this.motionPrompts.generate(promptInput)
   job=await this.save('video_jobs',job,{motionPromptPlan:plan})
  }
  // Persist Kling intent separately, before the paid image-to-video request.
  job=await this.save('video_jobs',job,{status:'generating_motion',motionAttemptedAt:new Date(this.clock()).toISOString()})
  const task=await this.video.generate({firstFrameUrl:bytesBase64(image),lipSyncFootage:job.route==='kling_lipsync',motionModel:job.motionModel,speech:job.route==='kling_native'?job.speech:undefined,motionPrompt:job.motionPrompt,motionPlan:job.motionPromptPlan!,durationSeconds:job.duration,aspectRatio:job.ratio,requestId:job.id+'-motion'})
  return this.save('video_jobs',job,{motionTaskId:task.taskId,leaseUntil:0,nextPoll:this.clock()+10000})
 }
 private async finishAvatar(job:VideoJob):Promise<VideoJob>{
  if(!this.media.finishAvatarVideo||!job.providerSourceKey||!job.avatarTaskId||job.providerSourceTaskId!==job.avatarTaskId)throw Error('The saved Avatar artifact cannot be verified. No provider request was made.')
  const audio=await this.media.read(job.sourceAudioKey!)
  if(await mediaSha256(audio)!==job.sourceAudioSha256||Math.abs(mp3PlaybackDuration(audio)-(job.measuredAudioDuration??0))>0.05)throw Error('Saved Avatar audio changed. The video was not selected.')
  const finalKey=this.key(job,'video/final/'+job.id+'.mp4')
  const videoFinishing=await this.media.finishAvatarVideo(job.providerSourceKey,finalKey,{duration:job.measuredAudioDuration!,ratio:job.ratio})
  return this.save('video_jobs',job,{status:'completed',finalKey,finalUrl:'/api/video/'+job.id+'/final',artifactProviderTaskId:job.avatarTaskId,videoFinishing,leaseUntil:0,nextPoll:0,error:null})
 }
 private async finishSilent(job:VideoJob):Promise<VideoJob>{
  if(!this.media.finishSilentVideo||!job.providerSourceKey||!job.motionTaskId||job.providerSourceTaskId!==job.motionTaskId)throw Error('The saved image-to-video artifact cannot be verified. No provider request was made.')
  const root=this.key(job,'video/')
  if(job.providerSourceKey!==root+'provider/'+job.id+'.mp4')throw Error('The saved image-to-video file does not belong to this job.')
  const finalKey=root+'final/'+job.id+'.mp4'
  const finished=await this.media.finishSilentVideo(job.providerSourceKey,finalKey,{duration:job.duration,ratio:job.ratio})
  return this.save('video_jobs',job,{status:'completed',finalKey,finalUrl:'/api/video/'+job.id+'/final',artifactProviderTaskId:job.motionTaskId,silentAudioRemoved:finished.removedAudioTracks>0,leaseUntil:0,nextPoll:0,error:null})
 }
 private async advanceAvatar(job:VideoJob):Promise<VideoJob>{
  // Recovery from a retained provider file is storage-only, even when its temporary URL has expired.
  if(job.providerSourceKey)return this.finishAvatar(job)
  if(!this.video.avatar||!this.video.avatarStatus)throw Error('Avatar provider is unavailable; no fallback was attempted.')
  if(!job.avatarAttemptedAt){
   const voice=await this.repo.get<VoiceGeneration>('voiceover_generations',job.voiceoverGenerationId)
   if(voice.owner!==job.owner||voice.projectId!==job.projectId||voice.status!=='completed'||voice.mock||!isElevenLabsVoice(voice)||voice.audioKey!==job.sourceAudioKey)throw Error('The selected saved voice changed; no Avatar request was made.')
   const [audio,image]=await Promise.all([this.media.read(job.sourceAudioKey!),this.media.read(job.owner+'/assets/'+job.imageAssetId)])
   if(await mediaSha256(audio)!==job.sourceAudioSha256||await mediaSha256(image)!==job.sourceImageSha256||Math.abs(mp3PlaybackDuration(audio)-job.duration)>0.05)throw Error('Saved Avatar assets or duration changed. Review the input before submitting again.')
   job=await this.save('video_jobs',job,{status:'generating_motion',avatarAttemptedAt:new Date(this.clock()).toISOString()})
   try{
    const task=await this.video.avatar({imageBase64:bytesBase64(image),audioBase64:bytesBase64(audio),prompt:AVATAR_PERFORMANCE_PROMPT+' Additional direction: '+job.motionPrompt,requestId:job.id+'-avatar'})
    return this.save('video_jobs',job,{avatarTaskId:task.taskId,leaseUntil:0,nextPoll:this.clock()+10000,error:null})
   }catch(e){
    if(e instanceof KlingRejectedError)throw e
    // Ambiguous submission: reconcile by external_task_id with GET only. Never POST twice.
    return this.save('video_jobs',job,{leaseUntil:0,nextPoll:this.clock()+30000,error:'Avatar submission could not be confirmed. Checking the existing request; no automatic resubmission. '+this.safeError(e)})
   }
  }
  let task
  try{task=await this.video.avatarStatus(job.avatarTaskId||job.id+'-avatar')}
  catch(e){return this.save('video_jobs',job,{leaseUntil:0,nextPoll:this.clock()+30000,error:'Avatar status unavailable. The existing request will only be queried, never resubmitted. '+this.safeError(e)})}
  if(job.avatarTaskId&&task.taskId!==job.avatarTaskId)throw Error('Avatar returned a different task ID. The result was not selected.')
  if(task.status==='failed')throw Error(task.error||'Avatar failed. No automatic retry or fallback was made.')
  if(task.status!=='completed')return this.save('video_jobs',job,{avatarTaskId:task.taskId,leaseUntil:0,nextPoll:this.clock()+10000,error:null})
  if(!task.videoUrl)throw Error('Avatar completed without a final video.')
  if(job.status!=='saving_video')return this.save('video_jobs',job,{avatarTaskId:task.taskId,providerBilling:task.providerBilling??job.providerBilling,status:'saving_video',leaseUntil:0,nextPoll:0,error:null})
  if(!this.media.storeProviderVideo)throw Error('Avatar media storage is unavailable.')
  const providerSourceKey=this.key(job,'video/provider/'+job.id+'.mp4')
  if(!job.providerSourceAttemptedAt)job=await this.save('video_jobs',job,{providerSourceAttemptedAt:new Date(this.clock()).toISOString()})
  await this.media.storeProviderVideo(task.videoUrl,providerSourceKey)
  job=await this.save('video_jobs',job,{providerSourceKey,providerSourceTaskId:task.taskId,leaseUntil:this.clock()+120000})
  return this.finishAvatar(job)
 }
 private canCheckV4(job:VideoJob){return this.clock()-Date.parse(job.motionAttemptedAt||job.createdAt)<24*3600_000}
 private checkV4Later(job:VideoJob,error:unknown){return this.save('video_jobs',job,{leaseUntil:0,nextPoll:this.clock()+30000,error:'Checking the existing Kling task. '+this.safeError(error)})}
 async advanceVideo(id:string):Promise<VideoJob> {
  let job=await this.repo.get<VideoJob>('video_jobs',id)
  if(['completed','failed'].includes(job.status)||job.leaseUntil>this.clock()||job.nextPoll>this.clock())return job
  try{job=await this.save('video_jobs',job,{leaseUntil:this.clock()+120000})}catch{return this.repo.get('video_jobs',id)}
  try {
   if(job.mock) {
    if(job.route==='kling_native'){
     const next=job.status==='queued'?'generating_motion':job.status==='generating_motion'?'saving_video':'completed'
     return await this.save('video_jobs',job,{status:next,leaseUntil:0,nextPoll:this.clock()+1000})
    }
    const next:Record<string,VideoJob['status']>={queued:'generating_motion',generating_motion:'motion_ready',motion_ready:'lip_syncing',lip_syncing:'saving_video',saving_video:'completed'}
    return await this.save('video_jobs',job,{status:job.route==='avatar'?(job.status==='queued'?'generating_motion':job.status==='generating_motion'?'saving_video':'completed'):job.route==='broll'?(job.status==='queued'?'generating_motion':'completed'):next[job.status]||'failed',leaseUntil:0,nextPoll:this.clock()+1000})
   }
   if(job.route&&!['kling_lipsync','kling_native','broll','legacy_lipsync','avatar'].includes(job.route))throw Error('This video method has been retired. Choose a Kling method to start a new job.')
   if(job.route==='avatar')return await this.advanceAvatar(job)
   if(job.route==='broll'&&isKlingV4Model(job.motionModel)&&job.providerSourceKey)return await this.finishSilent(job)
   if(job.status==='queued') {
    const image=await this.media.read(job.owner+'/assets/'+job.imageAssetId)
    if(image.length>5*1024*1024)throw Error('The selected first frame exceeds 5 MB.')
    return await this.submitMotion(job,image)
   }
   if(job.status==='generating_motion'||((job.route==='broll'||job.route==='kling_native')&&job.status==='saving_video')) {
    if(!job.motionTaskId){
     if(job.motionAttemptedAt&&isKlingV4Model(job.motionModel)&&this.video.reconcileV4&&this.canCheckV4(job)){
      try {
       const task=await this.video.reconcileV4(job.id+'-motion',job.motionModel)
       if(task)return await this.save('video_jobs',job,{motionTaskId:task.taskId,leaseUntil:0,nextPoll:0,error:null})
      }catch(error){return this.checkV4Later(job,error)}
      return this.checkV4Later(job,Error('The existing submission has no visible task ID yet.'))
     }
     if(job.motionAttemptedAt)throw Error('Motion submission could not be confirmed. Check Kling history before regenerating; no duplicate will be submitted.')
     const image=await this.media.read(job.owner+'/assets/'+job.imageAssetId)
     if(image.length>5*1024*1024)throw Error('The selected first frame exceeds 5 MB.')
     return await this.submitMotion(job,image)
    }
    let task
    try{task=await this.video.getStatus(job.motionTaskId,job.motionModel)}catch(error){
     if(isKlingV4Model(job.motionModel)&&this.canCheckV4(job)&&!(error instanceof KlingRejectedError))return this.checkV4Later(job,error)
     throw error
    }
    if(task.taskId!==job.motionTaskId)throw Error('Kling returned a different motion task. The result was not selected.')
    if(task.status==='failed')throw Error(task.error||'Motion generation failed. Explicitly regenerate to try again.')
    if(task.status!=='completed')return await this.save('video_jobs',job,{leaseUntil:0,nextPoll:this.clock()+10000,error:null})
    if(!task.videoUrl||!task.videoId)throw Error('Motion completed without a downloadable video.')
    const motionKey=this.key(job,'video/motion/'+job.id+'.mp4')
    if(job.route==='kling_lipsync'){
     if(!this.media.storeProviderVideo)throw Error('Cannot save the Kling source clip.')
     await this.media.storeProviderVideo(task.videoUrl,motionKey)
     return this.save('video_jobs',job,{status:'motion_ready',motionKey,providerBilling:task.providerBilling,motionVideoId:task.videoId,leaseUntil:0,nextPoll:0})
    }
    if(isKlingV4Model(job.motionModel)&&job.status!=='saving_video')return await this.save('video_jobs',job,{status:'saving_video',providerBilling:task.providerBilling,leaseUntil:0,nextPoll:0,error:null})
    if(job.route==='kling_native'){
     const finalKey=this.key(job,'video/final/'+job.id+'.mp4')
     try {
      await this.media.copyVideo(task.videoUrl,finalKey,{duration:job.duration,hasAudio:true,ratio:job.ratio,nativeSpeech:true})
     } catch(error) {
      if(this.canCheckV4(job)&&error instanceof VideoStorageUnavailable)return this.checkV4Later(job,error)
      throw error
     }
     return await this.save('video_jobs',job,{
      status:'completed',finalKey,finalUrl:'/api/video/'+job.id+'/final',artifactProviderTaskId:task.taskId,
      motionVideoId:task.videoId,providerBilling:task.providerBilling??job.providerBilling,leaseUntil:0,nextPoll:0,error:null,
     })
    }
    if(isKlingV4Model(job.motionModel)){
     if(!this.media.storeProviderVideo)throw Error('Provider media storage is unavailable.')
     const providerSourceKey=this.key(job,'video/provider/'+job.id+'.mp4')
     if(!job.providerSourceAttemptedAt)job=await this.save('video_jobs',job,{providerSourceAttemptedAt:new Date(this.clock()).toISOString()})
     await this.media.storeProviderVideo(task.videoUrl,providerSourceKey)
     job=await this.save('video_jobs',job,{providerSourceKey,providerSourceTaskId:task.taskId,motionVideoId:task.videoId,providerBilling:task.providerBilling??job.providerBilling})
     return await this.finishSilent(job)
    }
    const savedKey=motionKey
    await this.media.copyVideo(task.videoUrl,savedKey,{duration:job.duration,hasAudio:false,ratio:job.ratio})
    if(job.route==='broll')return await this.save('video_jobs',job,{status:'completed',motionVideoId:task.videoId,motionKey:job.motionModel?undefined:motionKey,finalKey:savedKey,finalUrl:'/api/video/'+job.id+'/final',artifactProviderTaskId:job.motionTaskId,providerBilling:task.providerBilling??job.providerBilling,leaseUntil:0,nextPoll:0,error:null})
    return await this.save('video_jobs',job,{status:'motion_ready',motionVideoId:task.videoId,motionKey,leaseUntil:0,nextPoll:0,error:null})
   }
   if(job.status==='motion_ready') {
    if(job.lipAttemptedAt)throw Error('Lip-sync submission was interrupted. Check Kling history before regenerating; no duplicate will be submitted.')
    if(!job.motionVideoId||!job.motionKey)throw Error('The motion result is missing. No lip-sync request was made.')
    const exact=job.route==='kling_lipsync'
    let duration:number,audio:Uint8Array|undefined,legacyAudioKey:string|undefined
    if(exact){audio=await this.originalRecording(job);duration=job.measuredAudioDuration!}
    else{
     const voice=await this.repo.get<VoiceGeneration>('voiceover_generations',job.voiceoverGenerationId)
     if(voice.owner!==job.owner||voice.projectId!==job.projectId||voice.status!=='completed'||voice.mock||!voice.audioKey)throw Error('Choose a completed real voice from this project.')
     duration=Math.min(voice.durationSeconds!,job.duration);legacyAudioKey=voice.audioKey
    }
    if(!job.faceSessionId||!job.faceId){
     if(job.faceAttemptedAt)throw Error('Face detection was interrupted. Check Kling history before explicitly regenerating; no automatic retry was made.')
     job=await this.save('video_jobs',job,{faceAttemptedAt:new Date(this.clock()).toISOString()})
     const face=await this.video.identifyFace(job.motionVideoId!,duration)
     return await this.save('video_jobs',job,{faceSessionId:face.sessionId,faceId:face.faceId,leaseUntil:0,nextPoll:0})
    }
    audio??=await this.media.read(legacyAudioKey!)
    if(audio.length>5*1024*1024)throw Error('Audio exceeds the Kling 5 MB limit.')
    job=await this.save('video_jobs',job,{status:'lip_syncing',lipAttemptedAt:new Date(this.clock()).toISOString()})
    const lipSyncAudio=exact?audio:attenuateMp3Gain(audio)
    let task
    try{task=await this.video.lipSync({sessionId:job.faceSessionId!,faceId:job.faceId!,audioBase64:bytesBase64(lipSyncAudio),duration,fullRecording:exact,requestId:job.id+'-lip'})}catch(error){
     if(exact&&!(error instanceof KlingRejectedError))return this.checkV4Later(job,error)
     throw error
    }
    return await this.save('video_jobs',job,{lipTaskId:task.taskId,leaseUntil:0,nextPoll:this.clock()+10000})
   }
   if(job.route==='kling_lipsync'&&job.lipAttemptedAt&&!job.lipTaskId&&this.clock()-Date.parse(job.lipAttemptedAt)<86400000){
    // Kling accepts external_task_id for lookup. This path never submits the request again.
    try{const existing=await this.video.lipStatus(job.id+'-lip');return await this.save('video_jobs',job,{lipTaskId:existing.taskId,leaseUntil:0,nextPoll:0,error:null})}
    catch(error){return this.checkV4Later(job,error)}
   }
   if(!job.lipTaskId)throw Error('Lip-sync submission could not be confirmed. Check Kling history before regenerating; no duplicate will be submitted.')
   let task
   try{task=await this.video.lipStatus(job.lipTaskId)}catch(error){
    if(job.route==='kling_lipsync'&&!(error instanceof KlingRejectedError)&&this.clock()-Date.parse(job.lipAttemptedAt??job.createdAt)<86400000)return this.checkV4Later(job,error)
    throw error
   }
   if(task.taskId!==job.lipTaskId)throw Error('Kling returned a different lip-sync task. The result was not selected.')
   if(task.status==='failed')throw Error(task.error||'Lip sync failed. Explicitly regenerate to try again.')
   if(task.status!=='completed')return await this.save('video_jobs',job,{leaseUntil:0,nextPoll:this.clock()+10000,error:null})
   if(!task.videoUrl)throw Error('Lip sync completed without a downloadable video.')
   if(job.status==='lip_syncing')return await this.save('video_jobs',job,{status:'saving_video',leaseUntil:0,nextPoll:0,error:null})
   const finalKey=this.key(job,'video/final/'+job.id+'.mp4')
   try{await this.media.copyVideo(task.videoUrl,finalKey,{duration:job.duration,hasAudio:true,ratio:job.ratio})}catch(error){
    if(job.route==='kling_lipsync'&&error instanceof VideoStorageUnavailable&&this.clock()-Date.parse(job.lipAttemptedAt??job.createdAt)<86400000)return this.checkV4Later(job,error)
    throw error
   }
   return await this.save('video_jobs',job,{status:'completed',finalKey,artifactProviderTaskId:job.lipTaskId,finalUrl:'/api/video/'+job.id+'/final',leaseUntil:0,nextPoll:0,error:null})
  } catch(e) {
   if(isKlingV4Model(job.motionModel)&&!(e instanceof KlingRejectedError)){
    const latest=await this.repo.get<VideoJob>('video_jobs',id)
    if(latest.motionAttemptedAt&&!latest.motionTaskId&&this.canCheckV4(latest))return this.checkV4Later(latest,e)
   }
   // Failed requests are terminal. GET/cron will never buy another attempt.
   const latest=await this.repo.get<VideoJob>('video_jobs',id)
   if(['completed','failed'].includes(latest.status))return latest
   return this.save('video_jobs',latest,{status:'failed',leaseUntil:0,error:this.safeError(e)})
  }
 }
}

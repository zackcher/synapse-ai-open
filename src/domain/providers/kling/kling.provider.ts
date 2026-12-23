import { isKlingV4Model, KLING_V4_MODELS, KLING_NATIVE_ENDPOINT, KLING_NATIVE_MODEL, KLING_NATIVE_MAX_SECONDS, KLING_NATIVE_SCRIPT_LIMIT, isKlingNativeLanguage, klingNativeLanguages, type KlingSpeech, type KlingV4Model } from '../../../shared/kling-model'
import { providerHttpError, providerTransportError, safeProviderText } from '../provider-http'
import type { VideoGenerationProvider, VideoGenerationRequest, VideoGenerationResult } from '../video-generation.provider'

export class KlingRejectedError extends Error {}
export class KlingTaskPendingError extends Error {}
export function parseKlingStatus(value:any,secrets:string[]=[]):VideoGenerationResult {
 if(value?.code!==0||!value.data||typeof value.data.task_id!=='string') throw Error('Kling returned an invalid task response. Check provider history before regenerating.')
 const d=value.data, statuses:Record<string,VideoGenerationResult['status']>={submitted:'queued',processing:'processing',succeed:'completed',failed:'failed'}
 if(!statuses[d.task_status]) throw Error('Kling returned an unknown task state. Check status again; no task was resubmitted.')
 const decimal=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0?String(v):typeof v==='string'&&/^\d{1,20}(\.\d{1,12})?$/.test(v)?v:undefined
 const units=decimal(d.final_unit_deduction),quota=decimal(d.final_balance_deduction?.quota),listPrice=decimal(d.final_balance_deduction?.list_price)
 const providerBilling=units!==undefined||quota!==undefined||listPrice!==undefined?{...(units!==undefined?{final_unit_deduction:units}:{}),...(quota!==undefined||listPrice!==undefined?{final_balance_deduction:{...(quota!==undefined?{quota}:{}),...(listPrice!==undefined?{list_price:listPrice}:{})}}:{})}:undefined
 const v=d.task_result?.videos?.[0]
 if(d.task_status==='succeed'&&(!v?.url||!v?.id)) throw Error('Kling completed without a downloadable video or video ID.')
 return {taskId:d.task_id,status:statuses[d.task_status],...(providerBilling?{providerBilling}:{}),...(v?{videoUrl:v.url,videoId:String(v.id)}:{}),...(d.task_status==='failed'?{error:'Kling could not complete this task'+(d.task_status_msg?': '+safeProviderText(d.task_status_msg,secrets):'. Review the source image/audio and provider task history before explicitly regenerating.')}:{})}
}
export interface LipSyncProvider extends VideoGenerationProvider {
 reconcileV4?(externalId:string,model:KlingV4Model):Promise<VideoGenerationResult | null>
 avatar?(input:{imageBase64:string;audioBase64:string;prompt:string;requestId:string}):Promise<VideoGenerationResult>
 avatarStatus?(taskId:string):Promise<VideoGenerationResult>
 avatarSupport?():Promise<{queryAccessible:boolean;submissionEntitlement:'unverified'}>
 identifyFace(videoId:string,duration:number):Promise<{sessionId:string;faceId:string}>
 lipSync(input:{sessionId:string;faceId:string;audioBase64:string;duration:number;fullRecording?:boolean;requestId:string}):Promise<VideoGenerationResult>
 lipStatus(taskId:string):Promise<VideoGenerationResult>
}
export function klingSoundEndTime(durationSeconds:number):number {
 // ElevenLabs' frame-count duration includes encoder padding. Kling validates
 // against the playable MP3 duration, so leave 50ms for decoder delay/padding.
 return Math.max(0,Math.floor(durationSeconds*1000)-50)
}
export class KlingProvider implements LipSyncProvider {
 private base:string
 constructor(private config:{apiKey:string;baseUrl:string;resolution:'720p'},private transport:typeof fetch=(...args)=>globalThis.fetch(...args)) {
  const url=new URL(config.baseUrl)
  if(url.protocol!=='https:'||url.hostname!=='api-singapore.klingai.com'||url.username||url.password||url.port||url.pathname!=='/'||url.search||url.hash) throw Error('Use the official Singapore Kling API origin.')
  this.base=url.origin
 }
 private async call(path:string,body?:unknown) {
  if(!this.config.apiKey) throw Error('Configure KLING_API_KEY on the server.')
  let r:Response
  try { r=await this.transport(this.base+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+this.config.apiKey,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual',signal:AbortSignal.timeout(20000)}) }
  catch(e) { throw providerTransportError(e,'Kling',[this.config.apiKey]) }
  if(!r.ok){const error=await providerHttpError(r,'Kling',[this.config.apiKey]);if(r.status>=400&&r.status<500&&r.status!==408)throw new KlingRejectedError(error.message+(/1102|Account balance not enough/i.test(error.message)?' This request used '+(path.includes('/avatar/')?'Kling Avatar':path==='/v1/videos/image2video'?'legacy Kling 3.0':path.includes('lip-sync')?'Kling lip sync':path===KLING_NATIVE_ENDPOINT?'Kling 4.0 native speech':path.endsWith('/kling-4.0')?'Kling 4.0':path.endsWith('/kling-4.0-flash')?'Kling 4.0 Flash':'the selected Kling operation')+'. Check eligible credits for this specific Kling operation.':''));throw error}
  let value:any;try{value=await r.json()}catch{throw Error('Kling returned invalid JSON. Check provider history; no automatic retry was made.')} if(value?.code!==0)throw new KlingRejectedError('Kling rejected this request'+(typeof value?.code==='number'?' (code '+value.code+')':'')+(value?.message?': '+safeProviderText(value.message,[this.config.apiKey]):'. Check provider access, balance and submitted inputs.')+' No automatic retry was made.');return value
 }
 generate(r:VideoGenerationRequest) {
  if(r.speech){
   if(r.motionModel!==KLING_NATIVE_MODEL)throw Error('Native speech requires Kling 4.0. No task was submitted.')
   return this.generateNativeSpeech(r,r.speech)
  }
  if(isKlingV4Model(r.motionModel))return this.generateV4(r,r.motionModel)
  if(r.motionModel!==undefined)throw Error('Unsupported Kling motion model. No request was submitted.')
  if(!Number.isInteger(r.durationSeconds)||r.durationSeconds<3||r.durationSeconds>15) throw Error('Choose a whole-second Kling duration from 3 to 15 seconds.')
  if(!r.motionPlan) throw Error('A validated structured motion plan is required before submitting to Kling.')
  // Raw first-frame base64 avoids making private R2 public. The prompt plan is
  // generated and persisted by the pipeline before this paid request is sent.
  return this.call('/v1/videos/image2video',{model_name:'kling-v3',image:r.firstFrameUrl.replace(/^data:image\/[^;]+;base64,/,''),prompt:r.motionPlan.prompt,negative_prompt:r.motionPlan.negative_prompt,cfg_scale:r.motionPlan.cfg_scale,duration:String(r.durationSeconds),mode:r.motionPlan.mode,sound:'off',external_task_id:r.requestId}).then(value=>parseKlingStatus(value,[this.config.apiKey]))
 }
 getStatus(id:string,model?:VideoGenerationRequest['motionModel']){
  if(isKlingV4Model(model))return this.v4Task('task_ids',id,model).then(task=>{if(!task)throw new KlingTaskPendingError('Kling has not returned the existing task yet.');return task})
  if(model!==undefined)throw Error('Unsupported saved Kling model. No fallback query was made.')
  return this.call('/v1/videos/image2video/'+encodeURIComponent(id)).then(value=>parseKlingStatus(value,[this.config.apiKey]))
 }
 private async generateNativeSpeech(request:VideoGenerationRequest,speech:KlingSpeech){
  if(!isKlingNativeLanguage(speech.language)||!speech.script.trim()||speech.script.length>KLING_NATIVE_SCRIPT_LIMIT){
   throw Error('Kling 4.0 native speech needs an approved script in the selected language.')
  }
  if(!Number.isInteger(request.durationSeconds)||request.durationSeconds<3||request.durationSeconds>KLING_NATIVE_MAX_SECONDS){
   throw Error('Kling 4.0 native speech requires a whole-second duration from 3 to 30 seconds.')
  }
  const image=request.firstFrameUrl.replace(/^data:image\/[^;]+;base64,/,'')
  if(!image||!request.requestId)throw Error('Kling 4.0 native speech requires a saved presenter image and a request ID.')
  const prompt=[
   'One continuous talking-head shot of the presenter in @presenter. Preserve their identity, framing, product and visible label.',
   'The presenter starts with relaxed lips, speaks directly to camera, and rests their mouth between phrases. Allow natural blinks, small conversational gestures and a steady eye-level camera. Keep the product angle steady and its label visible.',
   'Visual direction: '+request.motionPrompt,
   'Use one natural, clearly audible '+klingNativeLanguages[speech.language]+' voice. Keep the presenter’s lip movements synchronized to every phrase. Avoid music, other speakers and subtitles.',
   'Speak this approved dialogue without adding, translating, or repeating any words: “'+speech.script+'”',
  ].join('\n')
  const result=await this.call(KLING_NATIVE_ENDPOINT,{
   contents:[{type:'prompt',text:prompt},{type:'first_frame',url:image,id:'presenter'}],
   settings:{audio:'native',resolution:this.config.resolution,duration:request.durationSeconds,aspect_ratio:request.aspectRatio==='4:5'?'adaptive':request.aspectRatio},
   options:{external_task_id:request.requestId},
  })
  return this.parseV4Task(result.data,KLING_NATIVE_MODEL)
 }
 private async generateV4(r:VideoGenerationRequest,model:KlingV4Model){
  const selected=KLING_V4_MODELS[model]
  if(!Number.isInteger(r.durationSeconds)||r.durationSeconds<3||r.durationSeconds>selected.maxDuration)throw Error('Choose a '+selected.label+' length from 3 to '+selected.maxDuration+' seconds.')
  const image=r.firstFrameUrl.replace(/^data:image\/[^;]+;base64,/,'')
  const prompt=r.motionPrompt.trim()
  if(!prompt||!r.requestId||!image)throw Error('Kling image-to-video requires a saved image, motion direction and request ID.')
  const result=await this.call(selected.endpoint,{
   contents:[{type:'prompt',text:(r.lipSyncFootage?'One continuous talking-head take. Keep the mouth visible with gentle natural speaking motion for a later lip-sync pass. Silent audio. ':'Silent footage, no speech, music or sound. ')+prompt},{type:'first_frame',url:image}],
   settings:{resolution:'720p',duration:r.durationSeconds},
   options:{external_task_id:r.requestId},
  })
  return this.parseV4Task(result.data,model)
 }
 private parseV4Task(task:any,model:KlingV4Model):VideoGenerationResult {
  const states:Record<string,VideoGenerationResult['status']>={submitted:'queued',processing:'processing',succeeded:'completed',failed:'failed'}
  if(typeof task?.id!=='string'||!Object.hasOwn(states,task.status))throw Error('Kling returned an invalid task response.')
  const video=Array.isArray(task.outputs)?task.outputs.find((output:any)=>output?.type==='video'&&typeof output.id==='string'&&typeof output.url==='string'):undefined
  if(task.status==='succeeded'&&!video)throw Error('Kling completed without a downloadable MP4.')
  const decimal=(value:unknown)=>typeof value==='string'&&/^\d{1,20}(\.\d{1,12})?$/.test(value)?value:undefined
  const charges:NonNullable<NonNullable<VideoGenerationResult['providerBilling']>['flash']>['charges']=[]
  if(Array.isArray(task.billing))for(const charge of task.billing.slice(0,10)){
   const amount=decimal(charge?.amount),type=charge?.charge_type,currency=charge?.currency
   if(amount&&(type==='unit'||type==='cash'))charges.push({type,amount,...(currency==='USD'||currency==='CNY'?{currency}:{})})
  }
  const outputDuration=decimal(task.usage?.output_duration)
  return {taskId:task.id,status:states[task.status],...(video?{videoId:video.id,videoUrl:video.url}:{}),...(outputDuration||charges.length?{providerBilling:model==='kling-4.0-flash'?{flash:{outputDuration,charges}}:{v4:{model,outputDuration,charges}}}:{}),...(task.status==='failed'?{error:'Kling failed: '+(safeProviderText(task.message,[this.config.apiKey])||'Check provider history.')}:{} )}
 }
 private async v4Task(parameter:'task_ids'|'external_task_ids',id:string,model:KlingV4Model){
  const value=await this.call('/tasks?'+new URLSearchParams({[parameter]:id}))
  if(!Array.isArray(value.data))throw Error('Kling returned an invalid task list.')
  const task=value.data.find((item:any)=>item?.[parameter==='task_ids'?'id':'external_id']===id)
  return task?this.parseV4Task(task,model):null
 }
 reconcileV4(externalId:string,model:KlingV4Model){return this.v4Task('external_task_ids',externalId,model)}
 async accountPacks(){
  const now=Date.now(),query=new URLSearchParams({start_time:String(now-30*86400_000),end_time:String(now)})
  const result=await this.call('/account/costs?'+query)
  const packs=result.data?.resource_pack_subscribe_infos
  if(!Array.isArray(packs))throw Error('Kling did not return a resource package list.')
  return packs.map((pack:any)=>({
   name:safeProviderText(pack.resource_pack_name,[this.config.apiKey]),
   models:safeProviderText(pack.resource_pack_applicable_models,[this.config.apiKey]),
   tier:safeProviderText(pack.resource_pack_tier,[this.config.apiKey]),
   status:safeProviderText(pack.status,[this.config.apiKey]),
   remaining:Number.isFinite(pack.remaining_quantity)?pack.remaining_quantity:null,
   total:Number.isFinite(pack.total_quantity)?pack.total_quantity:null,
  }))
 }
 async identifyFace(videoId:string,duration:number) {
  const value=await this.call('/v1/videos/identify-face',{video_id:videoId})
  const faces=value?.data?.face_data
  if(value?.code!==0||!value.data?.session_id||!Array.isArray(faces)||faces.length!==1)throw Error('Kling requires one clearly visible presenter. Face detection did not return a single usable face; no lip-sync generation was submitted.')
  const face=faces[0]
  if(typeof face.face_id!=='string'||!Number.isFinite(face.start_time)||!Number.isFinite(face.end_time)||Math.min(face.end_time,duration*1000)-Math.max(0,face.start_time)<2000)throw Error('The presenter is not visible long enough for lip sync. No lip-sync generation was submitted.')
  return {sessionId:String(value.data.session_id),faceId:face.face_id}
 }
 lipSync(r:{sessionId:string;faceId:string;audioBase64:string;duration:number;fullRecording?:boolean;requestId:string}) {
  const soundEndTime=r.fullRecording?Math.floor(r.duration*1000):klingSoundEndTime(r.duration)
  return this.call('/v1/videos/advanced-lip-sync',{session_id:r.sessionId,face_choose:[{face_id:r.faceId,sound_file:r.audioBase64,sound_start_time:0,sound_end_time:soundEndTime,sound_insert_time:0,sound_volume:1,original_audio_volume:0}],external_task_id:r.requestId}).then(value=>parseKlingStatus(value,[this.config.apiKey]))
 }
 avatar(r:{imageBase64:string;audioBase64:string;prompt:string;requestId:string}) {
  if(!r.imageBase64||!r.audioBase64||!r.prompt||r.prompt.length>2500)throw Error('Avatar requires a saved image, recording and prompt of at most 2500 characters.')
  return this.call('/v1/videos/avatar/image2video',{image:r.imageBase64,sound_file:r.audioBase64,prompt:r.prompt,mode:'std',external_task_id:r.requestId}).then(value=>parseKlingStatus(value,[this.config.apiKey]))
 }
 avatarStatus(id:string){return this.call('/v1/videos/avatar/image2video/'+encodeURIComponent(id)).then(value=>parseKlingStatus(value,[this.config.apiKey]))}
 async avatarSupport(){const value=await this.call('/v1/videos/avatar/image2video?pageNum=1&pageSize=1');return {queryAccessible:Array.isArray(value.data),submissionEntitlement:'unverified' as const}}
 lipStatus(id:string){return this.call('/v1/videos/advanced-lip-sync/'+encodeURIComponent(id)).then(value=>parseKlingStatus(value,[this.config.apiKey]))}
}

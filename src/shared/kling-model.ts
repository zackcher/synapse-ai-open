export const KLING_NATIVE_MODEL = 'kling-4.0' as const
export const KLING_NATIVE_ENDPOINT = '/omni-video/kling-4.0'
export const KLING_NATIVE_MAX_SECONDS = 30
export const KLING_NATIVE_SCRIPT_LIMIT = 1000

// Moroccan Darija can be submitted for a manual test. Its native speech quality is unverified.
export const klingNativeLanguages = {en:'English',fr:'French','ar-MA':'Moroccan Darija'} as const
export type KlingNativeLanguage = keyof typeof klingNativeLanguages
export const isKlingNativeLanguage = (language:unknown):language is KlingNativeLanguage =>
 typeof language==='string' && Object.hasOwn(klingNativeLanguages,language)
export type KlingSpeech = {script:string;language:KlingNativeLanguage}
export const KLING_NATIVE_LANGUAGE_ERROR = 'Choose English, French or Moroccan Darija in the brief to use Kling 4.0 native speech.'

export type SpeechVideoRoute = 'kling_lipsync'|'kling_native'|'avatar'|'legacy_lipsync'
export type SpeechMethodAccess = {status:'ready'|'disabled'|'unverified'|'rejected';reason?:string}
export type SpeechMethods = Record<SpeechVideoRoute,SpeechMethodAccess>

/** Canonical endpoint identifiers from Kling's documented 4.0 image-to-video API. */
export const KLING_V4_MODELS = {
 'kling-4.0': {label:'Kling 4.0',endpoint:'/image-to-video/kling-4.0',maxDuration:30},
 'kling-4.0-flash': {label:'Kling 4.0 Flash',endpoint:'/image-to-video/kling-4.0-flash',maxDuration:20},
} as const
export type KlingV4Model = keyof typeof KLING_V4_MODELS
export const isKlingV4Model = (value:unknown):value is KlingV4Model => typeof value==='string' && Object.hasOwn(KLING_V4_MODELS,value)
export function resolveKlingMotionModel(raw:string|undefined):{model:KlingV4Model|null;error:string|null} {
 const name=(raw??'kling-4.0').trim().toLowerCase()
 const aliases:Record<string,KlingV4Model>={'kling 4.0':'kling-4.0','kling 4.0 flash':'kling-4.0-flash'}
 const model=isKlingV4Model(name)?name:Object.hasOwn(aliases,name)?aliases[name]:undefined
 return model?{model,error:null}:{model:null,error:'SYNAPSE_KLING_MODEL must be kling-4.0 or kling-4.0-flash. No model substitution or generation was made.'}
}

/** Distinguish the configured I2V model from separately selected talking-head APIs. */
export function klingVideoMethod(route:SpeechVideoRoute|'broll',model?:KlingV4Model|null){
 if(route==='kling_lipsync')return {label:'Kling 4.0 + Kling Lip Sync',endpoint:KLING_V4_MODELS['kling-4.0'].endpoint}
 if(route==='kling_native')return {label:'Kling 4.0 Native Audio',endpoint:KLING_NATIVE_ENDPOINT}
 if(route==='avatar')return {label:'Kling Avatar',endpoint:'/v1/videos/avatar/image2video'}
 if(route==='legacy_lipsync')return {label:'Kling 3.0 + lip sync',endpoint:'/v1/videos/image2video'}
 if(route!=='broll')return {label:'Archived video method',endpoint:null}
 return {label:model?KLING_V4_MODELS[model].label:'model unavailable',endpoint:model?KLING_V4_MODELS[model].endpoint:null}
}

export type KlingPackage = {
 name:string
 models:string
 tier:string
 status:string
 remaining:number|null
 total:number|null
}
export type KlingPackReadiness = {configured:boolean;mock:boolean;packages:KlingPackage[];error?:string}
export type KlingSpeechFunding = {status:'ready'|'unverified'|'insufficient';reason:string;reportedUnits?:number;canTryLipSyncOnce?:true}

export function klingSpeechFunding(report:KlingPackReadiness,seconds:number):KlingSpeechFunding {
 if(report.mock)return {status:'ready',reason:'Simulation uses no Kling units.'}
 if(!report.configured)return {status:'unverified',reason:'Kling credentials are unavailable. Configure KLING_API_KEY before generating.'}
 if(report.error)return {status:'unverified',reason:'Kling credit eligibility could not be verified. '+report.error}
 // This endpoint reports packages with a delay. It does not prove a cash balance or guarantee acceptance.
 const eligible=report.packages.filter(pack=>pack.status==='online' && pack.tier==='flagship' &&
  /\bkling[\s-]+4\.0(?![\w.]|[\s-]+flash\b)/i.test(pack.models))
 const units=eligible.flatMap(pack=>pack.remaining!==null&&Number.isFinite(pack.remaining)&&pack.remaining>=0?[pack.remaining]:[])
 if(!units.length)return {status:'unverified',reason:'Kling did not report an active Flagship package with a known balance for Kling 4.0. Verify eligible credits in the Kling developer account.'}
 const reportedUnits=Math.max(...units)
 if(reportedUnits<seconds)return {status:'insufficient',reportedUnits,reason:'Kling reports '+reportedUnits+' eligible package units; '+seconds+'s at 720p requires about '+seconds+'. Choose a shorter duration or confirm your package in the Kling developer account.'}
 return {status:'ready',reportedUnits,reason:seconds+' estimated Kling units for '+seconds+'s at 720p. Package balances can lag.'}
}

/** Avatar standard mode uses 0.4 units per second. Package balances are delayed. */
export function klingAvatarFunding(report:KlingPackReadiness,seconds:number):KlingSpeechFunding {
 if(report.mock)return {status:'ready',reason:'Simulation uses no Kling units.'}
 if(!report.configured||report.error)return {status:'unverified',reason:'Avatar credit eligibility is unverified. '+(report.error||'Kling account data is unavailable.')}
 const eligible=report.packages.filter(pack=>{
  if(pack.status!=='online'||pack.remaining===null||!Number.isFinite(pack.remaining)||pack.remaining<0)return false
  if(/\b(?:except|exclud\w*|without|not (?:compatible with|supported for|including))\b[^.;]*\bavatar\b/i.test(pack.models))return false
  return /\bavatar\b/i.test(pack.models) || (pack.tier==='general' && /\bvideo\b/i.test(pack.name) &&
   /\ball (?:video )?(?:models|capabilities)\b/i.test(pack.models) && !/\b(?:only for|limited to|restricted to)\b/i.test(pack.models))
 })
 if(!eligible.length)return {status:'unverified',reason:'Avatar credit eligibility is unverified. Kling did not report an active package explicitly covering Avatar.'}
 const reportedUnits=Math.max(...eligible.map(pack=>pack.remaining!))
 const estimatedUnits=seconds*0.4
 if(reportedUnits<=0||reportedUnits+1e-9<estimatedUnits){
  // Account Usage is a delayed package report and cannot verify other funding.
  return {status:'unverified',reportedUnits,reason:'Avatar credit eligibility is unverified. Kling reports '+reportedUnits+' eligible units against an estimated '+Number(estimatedUnits.toFixed(3))+'. The balance may lag.'}
 }
 return {status:'ready',reportedUnits,reason:'Kling reports '+reportedUnits+' eligible Avatar units. Package balances can lag.'}
}

/** 720p first-frame generation, one face lookup, then five-second lip-sync billing blocks. */
export function klingEstimate(seconds:number,recording:boolean,reuseMotion=false){
 const footage=reuseMotion?0:seconds
 const face=recording?0.05:0,lip=recording?Math.ceil(seconds/5)*0.5:0
 return {footage,face,lip,total:Number((footage+face+lip).toFixed(2))}
}
export function klingRecordingFunding(report:KlingPackReadiness,seconds:number,reuseMotion=false):KlingSpeechFunding {
 if(report.mock)return {status:'ready',reason:'Simulation uses no Kling units.'}
 const motion=klingSpeechFunding(report,seconds)
 if(!reuseMotion&&motion.status!=='ready')return motion
 const cost=klingEstimate(seconds,true,reuseMotion)
 const reason='Kling has not confirmed credit coverage for face recognition and Lip Sync.'
 if(!report.configured||report.error)return {status:'unverified',reason}
 const active=report.packages.filter(p=>p.status==='online'&&p.remaining!==null&&Number.isFinite(p.remaining))
 const eligible=active.filter(p=>{
  const text=p.models.toLowerCase()
  if(/(?:except|excluding|without|does not support)[^.;]*(?:lip[ -]?sync|face|all video)/i.test(text))return false
  return (/lip[ -]?sync/i.test(text)&&/face (?:recognition|identification|detection)/i.test(text)) || (p.tier==='general'&&/video/i.test(p.name)&&/all (?:video )?(?:models|capabilities)/i.test(text)&&!/(?:only for|limited to)/i.test(text))
 })
 if(!eligible.length)return {status:'unverified',reason,canTryLipSyncOnce:true}
 const funded=eligible.some(p=>p.remaining!+1e-9>=cost.face+cost.lip+(p.tier==='flagship'&&!reuseMotion?cost.footage:0))
 return funded?{status:'ready',reason:'Kling reports credit coverage for face recognition and Lip Sync. Balances can lag.'}:{status:'insufficient',reason:'The reported eligible balance is below the estimated Kling Lip Sync and face recognition cost.'}
}

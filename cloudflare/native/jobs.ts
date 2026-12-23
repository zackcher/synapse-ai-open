import { CloudStore } from './store'
import type { CloudJob,Env,JobKind } from './types'
import { now } from './types'
import { imagePayload,scriptPayload,klingPayload,klingToken,openai,providerRequest,ProviderError,editingPayload } from './providers'
import { imageDimensions,putImage,putVideo,inspectVideo,createSignedMediaUrl } from './media'
import { scenesFor,workflow } from './creative'
import type { UgcProject,UgcJob } from '../../src/shared/ugc'
import type { ImageJob } from '../../src/shared/image'
import { base64Bytes,bytesBase64 } from './codec'
export { base64Bytes,bytesBase64 } from './codec'
import { advancePhase1,diagnoseOpenAI } from './phase1'
export function imageView(job:CloudJob):ImageJob{
 return {...job.params,id:job.id,status:job.state==='submitting'?'queued':job.state==='needs_review'?'interrupted':job.state,stage:job.result?'Saved in R2':job.state==='submitting'?'Submitting to OpenAI':job.state==='queued'?'Queued at OpenAI':'Generating at OpenAI',error:job.error,assetId:job.result?.assetId||null,exportAssetId:job.result?.assetId||null,generatedWidth:job.result?.width,generatedHeight:job.result?.height,createdAt:job.createdAt,updatedAt:job.updatedAt,exportMode:'browser-fit'} as ImageJob
}
export function videoView(job:CloudJob):UgcJob{
 return {id:job.id,projectId:job.projectId,status:job.state==='ready'?'ready':job.state==='failed'?'failed':job.state==='needs_review'?'needs_review':'running',stage:job.params.phase==='editing'?'Adding captions and offer with external editor':job.kind==='script'?'Writing script at OpenAI':job.state==='ready'?'Saved in Cloudflare R2':'Generating video at Kling',error:job.error,sceneIndex:null,startedAt:job.createdAt,updatedAt:job.updatedAt,finishedAt:['ready','failed','needs_review'].includes(job.state)?job.updatedAt:null,kind:job.kind} as UgcJob
}
export async function submit(store:CloudStore,kind:JobKind,projectId:string,requestId:string,params:any,inputImage?:string){
 if(kind==='video'&&store.env.USE_MOCK_ETAPE_2!=='false')throw Error('Étape 2 is mock-only. Live video and rendering providers are disabled.')
 if(store.env.SYNAPSE_ENABLE_GENERATION!=='true')throw Error('Generation is disabled. The administrator must enable it after configuring provider secrets and billing.')
 const prior=(await store.jobs()).filter(j=>j.projectId===projectId&&['submitting','queued','running'].includes(j.state))
 const duplicate=prior.find(j=>j.requestId===requestId);if(duplicate)return duplicate
 if(prior.length)throw Error('This collection already has an active generation job. Wait for it to finish.')
 const created=await store.createJob(kind,projectId,requestId,params)
 if(!created.created)return created.job
 let job=created.job
 try{
  let result:any,providerId:string
  if(kind==='video'){
   const project=await store.require<UgcProject>('ugc',projectId)
   const a=await store.require('assets',project.productImageId!)
   const source=await store.env.MEDIA.get(store.key(a.id))
   if(!source)throw new ProviderError('Product media is unavailable in R2.',true)
   const image=inputImage||bytesBase64(new Uint8Array(await source.arrayBuffer()))
   const meta=imageDimensions(base64Bytes(image))
   if(meta.mime==='image/webp'||meta.width<300||meta.height<300||Math.abs(meta.width/meta.height-9/16)>0.02)throw new ProviderError('Prepare a vertical 9:16 product reference, at least 300 px wide, before requesting this video.',true)
   result=await providerRequest(store.env.SYNAPSE_KLING_BASE_URL||'https://api-singapore.klingai.com/v1','videos/image2video',await klingToken(store.env),klingPayload(store.env,project,image))
   if(result.code!==0)throw new ProviderError('Kling rejected the request. Check model access and your provider dashboard.',true)
   providerId=result.data?.task_id
  }else{
   const cfg=openai(store.env,kind)
   let payload:any
   if(kind==='script')payload=scriptPayload(store.env,await store.require<UgcProject>('ugc',projectId))
   else{
    const refs:string[]=[];let size=0
    for(const id of [...params.referenceIds,...params.productIds]){
     const asset=await store.require('assets',id),data=await store.env.MEDIA.get(store.key(id));if(!data)throw new ProviderError('An uploaded reference is unavailable in R2.',true)
     size+=data.size;if(size>5*1024*1024)throw new ProviderError('Combined references must fit within 5 MB for this MVP.',true)
     refs.push('data:'+asset.mime+';base64,'+bytesBase64(new Uint8Array(await data.arrayBuffer())))
    }
    payload=imagePayload(store.env,params,refs)
   }
   result=await providerRequest(cfg.base,'responses',cfg.key,payload);providerId=result.id
  }
  if(!providerId)throw new ProviderError('Provider accepted the request without a usable task ID. Inspect your provider dashboard before retrying.')
  job=await store.saveJob(job,{providerId,state:'queued',leaseUntil:0,nextPoll:Date.now()+30000})
 }catch(e){
  job=await store.saveJob(job,{state:e instanceof ProviderError&&e.definite?'failed':'needs_review',error:e instanceof Error?e.message:'Submission could not be confirmed. Inspect the provider dashboard.',leaseUntil:0})
 }
 return job
}
async function remoteVideo(store:CloudStore,projectId:string,url:string,render=false){
 const parsed=new URL(url),configured=(render?store.env.SYNAPSE_RENDER_RESULT_HOSTS:store.env.SYNAPSE_KLING_RESULT_HOSTS)?.split(',').map(v=>v.trim()).filter(Boolean)||[]
 const hosts=render?['shotstack-api-v1-output.s3-ap-southeast-2.amazonaws.com']:['klingai.com','kling.com']
 if(parsed.protocol!=='https:'||parsed.username||parsed.password||!([...hosts].some(h=>parsed.hostname===h||parsed.hostname.endsWith('.'+h))||configured.includes(parsed.hostname)))throw new ProviderError('Add this provider media hostname to '+(render?'SYNAPSE_RENDER_RESULT_HOSTS':'SYNAPSE_KLING_RESULT_HOSTS')+' after checking the provider dashboard.',true)
 const response=await fetch(parsed,{redirect:'manual',signal:AbortSignal.timeout(20000)})
 if(!response.ok)throw Error('The completed provider video could not be downloaded. Retry status checking shortly.')
 await putVideo(store,projectId,response)
 let metadata
 try{metadata=await inspectVideo(store,projectId)}catch(e){throw new ProviderError(e instanceof Error?e.message:'Invalid provider MP4.',true)}
 if(Math.abs(metadata.duration-15)>0.3||!metadata.hasAudio||Math.abs(metadata.width/metadata.height-9/16)>0.02)throw new ProviderError('Provider media did not pass the 15-second vertical video and audio checks. Inspect the provider output.',true)
 return metadata
}
export async function advance(store:CloudStore,job:CloudJob,origin:string):Promise<CloudJob>{
 if(job.params.phase1)return advancePhase1(store,job)
 if(job.kind==='video'&&store.env.USE_MOCK_ETAPE_2!=='false'&&['submitting','queued','running'].includes(job.state))return store.saveJob(job,{state:'needs_review',error:'Étape 2 is mock-only. No live video or renderer status call was made.',leaseUntil:0})
 if(store.env.SYNAPSE_ACTIVE_PHASE==='image-mvp'&&['submitting','queued','running'].includes(job.state))return store.saveJob(job,{state:'needs_review',error:'This legacy module is not connected during Phase 1.',leaseUntil:0})
 if(!['submitting','queued','running'].includes(job.state)||!await store.claim(job))return job
 if(Date.now()-Date.parse(job.createdAt)>24*3600*1000)return store.saveJob(job,{state:'needs_review',leaseUntil:0,error:'This job has waited more than 24 hours. Review the provider dashboard before resubmitting.'})
 if(!job.providerId)return store.saveJob(job,{state:'needs_review',leaseUntil:0,error:'Submission was interrupted before its task ID was saved. Review the provider dashboard before submitting again.'})
 try{
  if(job.kind==='image'||job.kind==='script'){
   const cfg=openai(store.env,job.kind),r=await providerRequest(cfg.base,'responses/'+encodeURIComponent(job.providerId),cfg.key)
   if(['failed','cancelled','incomplete'].includes(r.status))throw new ProviderError('OpenAI did not complete this job. Check model permissions, safety restrictions and account balance before retrying.',true)
   if(r.status!=='completed')return store.saveJob(job,{state:'running',leaseUntil:0,nextPoll:Date.now()+60000})
   if(job.kind==='image'){
    const image=r.output?.find((v:any)=>v.type==='image_generation_call'&&v.result)
    if(!image)throw new ProviderError('OpenAI completed without an image. Adjust the prompt and retry.',true)
    let bytes:Uint8Array,meta:ReturnType<typeof imageDimensions>
    try{bytes=base64Bytes(image.result);meta=imageDimensions(bytes);if(bytes.length>5*1024*1024)throw Error('Generated image exceeds the MVP 5 MB limit. Try a simpler prompt or lower-complexity composition.')}catch(e){throw new ProviderError(e instanceof Error?e.message:'Invalid provider image.',true)}
    const asset=await putImage(store,job.projectId,'Generated image.jpg',bytes)
    return store.saveJob(job,{state:'ready',result:{assetId:asset.id,...meta},error:null,leaseUntil:0})
   }
   const text=(r.output||[]).flatMap((v:any)=>v.content||[]).filter((v:any)=>v.type==='output_text').map((v:any)=>v.text).join('')
   let parsed:any
   try{parsed=JSON.parse(text)}catch{throw new ProviderError('The completed script was not valid JSON. Use the manual script or retry.',true)}
   if(!Array.isArray(parsed.scenes)||parsed.scenes.length!==3||parsed.scenes.some((s:any)=>!s.title||!s.narration||!s.visualPrompt))throw new ProviderError('The provider script was incomplete. Use the editable manual script or retry.',true)
   const project=await store.require<UgcProject>('ugc',job.projectId);project.scenes=scenesFor(project,parsed.scenes);project.step='Configure';project.updatedAt=now();project.creative=workflow(project)
   await store.put('ugc',project);return store.saveJob(job,{state:'ready',result:{script:true},error:null,leaseUntil:0})
  }
  let url:string|undefined,edited=false
  if(job.params.phase==='editing'){
   const r=await providerRequest(store.env.SYNAPSE_SHOTSTACK_BASE_URL||'https://api.shotstack.io/edit/v1','render/'+encodeURIComponent(job.providerId)+'?data=false',store.env.SYNAPSE_SHOTSTACK_KEY!,undefined,'x-api-key')
   if(r.response?.status==='failed')throw new ProviderError('External editing failed. Check the renderer dashboard and credits.',true)
   if(r.response?.status==='done'){url=r.response.url;edited=true}
  }else{
   const r=await providerRequest(store.env.SYNAPSE_KLING_BASE_URL||'https://api-singapore.klingai.com/v1','videos/image2video/'+encodeURIComponent(job.providerId),await klingToken(store.env))
   if(r.code!==0||r.data?.task_status==='failed')throw new ProviderError('Kling did not complete this video. Check the provider dashboard, prompt and account balance.',true)
   if(r.data?.task_status==='succeed')url=r.data.task_result?.videos?.[0]?.url
  }
  if(!url)return store.saveJob(job,{state:'running',leaseUntil:0,nextPoll:Date.now()+60000})
  const metadata=await remoteVideo(store,job.projectId,url,edited)
  const project=await store.require<UgcProject>('ugc',job.projectId)
  if(!edited&&store.env.SYNAPSE_SHOTSTACK_KEY){
   if(!store.env.SYNAPSE_MEDIA_SIGNING_KEY)throw new ProviderError('Set SYNAPSE_MEDIA_SIGNING_KEY to let the external editor read a temporary signed R2 source.',true)
   // Persist the transition before submission; never resubmit an ambiguous render.
   job=await store.saveJob(job,{params:{...job.params,phase:'editing',generationId:job.providerId},providerId:null,state:'submitting',leaseUntil:Date.now()+60000})
   const source=await createSignedMediaUrl(store.env,origin,store.owner,project.id,Math.floor(Date.now()/1000)+3600)
   const r=await providerRequest(store.env.SYNAPSE_SHOTSTACK_BASE_URL||'https://api.shotstack.io/edit/v1','render',store.env.SYNAPSE_SHOTSTACK_KEY,editingPayload(project,source),'x-api-key')
   if(!r.response?.id)throw new ProviderError('External renderer accepted no task ID. Review its dashboard before retrying.')
   return store.saveJob(job,{providerId:r.response.id,state:'running',leaseUntil:0,nextPoll:Date.now()+60000})
  }
  project.videoWidth=metadata.width;project.videoHeight=metadata.height;project.videoPath='/api/ugc/'+project.id+'/video';project.videoFingerprint=job.id;project.step='Review';project.updatedAt=now()
  project.scenes=project.scenes.map(s=>({...s,status:'ready',providerTaskId:job.params.generationId||job.providerId,clipPath:null}));project.creative=workflow(project,true,edited)
  await store.put('ugc',project)
  return store.saveJob(job,{state:'ready',result:{...metadata,edited,video:true},error:null,leaseUntil:0})
 }catch(e){
  const terminal=e instanceof ProviderError&&e.definite
  if(job.state==='submitting')return store.saveJob(job,{state:terminal?'failed':'needs_review',error:e instanceof Error?e.message:'External editing submission could not be confirmed.',leaseUntil:0})
  return store.saveJob(job,{state:terminal?'failed':'running',error:e instanceof Error?e.message:'Status check failed. It will retry without resubmitting generation.',leaseUntil:0,nextPoll:Date.now()+120000})
 }
}
export async function refresh(store:CloudStore,kind:JobKind|undefined,origin:string){
 const jobs=await store.jobs(kind)
 // One due job per request keeps Free-tier orchestration bounded.
 const due=jobs.find(j=>['queued','running','submitting'].includes(j.state)&&j.nextPoll<=Date.now()&&j.leaseUntil<Date.now())
 if(due)await advance(store,due,origin)
 return store.jobs(kind)
}
export async function scheduled(env:Env,origin:string){
 const r=await env.DB.prepare("SELECT owner,id FROM synapse_jobs WHERE state IN ('queued','running','submitting') AND next_poll<=? AND lease_until<? ORDER BY next_poll LIMIT 1").bind(Date.now(),Date.now()).all<{owner:string;id:string}>()
 for(const row of r.results){const store=new CloudStore(env,row.owner),job=await store.job(row.id);if(job)await advance(store,job,origin)}
 if(!r.results.length){
  const blocked=await env.DB.prepare("SELECT owner,id FROM synapse_jobs WHERE state='needs_review' AND json_extract(value,'$.params.phase1')=1 ORDER BY created_at DESC LIMIT 1").all<{owner:string;id:string}>()
  for(const row of blocked.results){const store=new CloudStore(env,row.owner),old=await store.get('provider_diagnostics','openai');if(!old||old.diagnosticVersion!==2||Date.now()-Date.parse(old.checkedAt)>15*60*1000)await store.put('provider_diagnostics',{...await diagnoseOpenAI(env),forJobId:row.id})}
 }
}

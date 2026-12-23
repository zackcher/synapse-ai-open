import { z } from 'zod'
import type { Env,CloudJob } from './types'
import { uuid,now,MAX_IMAGE_BYTES } from './types'
import { CloudStore } from './store'
import { base64Bytes,bytesBase64 } from './codec'
import { imageDimensions } from './media'
import { IMAGE_FORMATS } from '../../src/shared/image'
import type { Phase1Brief,Phase1Generation,Phase1Project,Phase1State,ThinkerOutput } from '../../src/shared/phase1'
import { EMPTY_PHASE1_BRIEF,projectInputFromBrief,normalizePhase1Brief } from '../../src/shared/phase1'
import { ProjectInputSchema,ProjectLanguageSchema,ProjectDurationSchema } from '../../src/domain/project/project.schema'
import type { ProjectInput } from '../../src/domain/project/project.types'
import { buildThinkerRequest,parseThinkerResponse,ThinkerInvalidOutputError } from '../../src/domain/thinker/thinker.service'
import { parseServerEnv } from '../../src/config/env.schema'
const recordId=z.string().uuid(),format=z.enum(['portrait','square','story','landscape'])
export const briefSchema=z.object({productName:z.string().trim().max(150),productDescription:z.string().trim().max(4000),creativeRequest:z.string().trim().max(12000),goal:z.string().trim().max(1000),audience:z.string().trim().max(1000),language:ProjectLanguageSchema,format,productIds:z.array(recordId).max(5),referenceIds:z.array(recordId).max(5),presenterStyle:z.string().trim().max(1000),duration:ProjectDurationSchema,creatorGender:z.enum(['man','woman']).optional(),environment:z.enum(['home','bedroom','living-room','workspace','bathroom']).optional()})
export const PHASE1_SIZES={story:'864x1536',portrait:'1024x1280',square:'1024x1024',landscape:'1536x864'} as const
export const phase1Models=(env:Env)=>{const config=parseServerEnv(env);return {thinker:config.THINKER_MODEL,image:config.IMAGE_MODEL}}
class OpenAIError extends Error {constructor(message:string,readonly code:string,readonly definite:boolean){super(message)}}
const safe=(env:Env,message:string)=>message.replaceAll(env.OPENAI_API_KEY||'__absent_secret__','[redacted]').replaceAll(env.OPENAI_API_KEY?.trim()||'__absent_trimmed_secret__','[redacted]').replace(/sk-[A-Za-z0-9_-]+/g,'[redacted]').slice(0,1800)
function enabled(env:Env){return env.SYNAPSE_PHASE1_ENABLED==='true'}
function requireOpenAI(env:Env){
 if(!env.OPENAI_API_KEY)throw new OpenAIError('OpenAI is not connected. Configure the OPENAI_API_KEY Cloudflare secret; do not paste it into the app.', 'configuration_required',true)
 if(!enabled(env))throw new OpenAIError('Phase 1 AI requests are disabled by the administrator.','generation_disabled',true)
 const key=env.OPENAI_API_KEY.trim()
 if(!key||/[^\x21-\x7E]/.test(key)||key.startsWith('OPENAI_API_KEY='))throw new OpenAIError('The OPENAI_API_KEY server secret has invalid formatting. Store only the key value, without a variable name, embedded spaces or line breaks.','invalid_secret_format',true)
 return key
}
export async function openaiRequest(env:Env,path:string,body?:unknown){
 const key=requireOpenAI(env)
 let response:Response
 try{response=await fetch('https://api.openai.com/v1/'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual',signal:AbortSignal.timeout((body as any)?.background?25000:55000)})}
 catch(error){
  const detail=safe(env,error instanceof Error?error.name+': '+error.message:'Transport failed.')
  throw new OpenAIError((body===undefined?'The provider status check could not connect. Synapse will check again. ':'Submission could not be confirmed. Check provider history before retrying; Synapse will not submit it again automatically. ')+detail,'network_error',false)
 }
 if(response.status>=300&&response.status<400)throw new OpenAIError('OpenAI returned an unexpected redirect. Credentials were not forwarded. Check provider status before retrying.','provider_redirect',body===undefined)
 let data:any
 try{data=await response.json()}catch{throw new OpenAIError('OpenAI returned an unreadable response. Check status before retrying.','provider_response_error',false)}
 if(!response.ok){
  const code=String(data.error?.code||data.error?.type||'provider_error')
  const detail=safe(env,String(data.error?.message||'OpenAI returned HTTP '+response.status+'.'))
  const help=code==='insufficient_quota'?'OpenAI quota or billing is unavailable. Check your API project billing and limits. ':response.status===401?'OpenAI rejected the configured server credential. ':response.status===429?'OpenAI rate limit reached. Wait before retrying. ':code==='model_not_found'?'The configured model is unavailable to this API project. ':''
  throw new OpenAIError(help+detail,code,response.status>=400&&response.status<500&&response.status!==408)
 }
 return data
}

/** Read-only provider checks. Never submits or retries a generation. No key values are returned. */
export async function diagnoseOpenAI(env:Env){
 const diagnosticVersion=2,checkedAt=now(),model=phase1Models(env).thinker,path='models/'+encodeURIComponent(model)
 let rawHeaderRejected=false,rawError:string|null=null
 const started=Date.now()
 try{
  const response=await fetch('https://api.openai.com/v1/'+path,{headers:{Authorization:'Bearer '+env.OPENAI_API_KEY},redirect:'manual',signal:AbortSignal.timeout(10000)})
  await response.body?.cancel()
 }catch(error){rawHeaderRejected=true;rawError=safe(env,error instanceof Error?error.name+': '+error.message:'Transport failed.')}
 try{
  const modelInfo=await openaiRequest(env,path)
  const config=parseServerEnv(env)
  const models=await Promise.all([config.IMAGE_MODEL,config.OPENAI_TTS_MODEL].map(async name=>{
   try { const info=await openaiRequest(env,'models/'+encodeURIComponent(name));return {name,accessible:info.id===name} }
   catch(error){return {name,accessible:false,error:safe(env,error instanceof Error?error.message:'Model lookup failed.')} }
  }))
  return {id:'openai',diagnosticVersion,checkedAt,model,models,configured:!!env.OPENAI_API_KEY,modelAccessible:modelInfo.id===model,ok:modelInfo.id===model,rawHeaderRejected,rawError,normalizedOuterWhitespace:env.OPENAI_API_KEY!==env.OPENAI_API_KEY?.trim(),latencyMs:Date.now()-started}
 }catch(error){
  return {id:'openai',diagnosticVersion,checkedAt,model,configured:!!env.OPENAI_API_KEY,modelAccessible:false,ok:false,code:error instanceof OpenAIError?error.code:'diagnostic_error',error:safe(env,error instanceof Error?error.message:'Provider check failed.'),rawHeaderRejected,rawError,normalizedOuterWhitespace:env.OPENAI_API_KEY!==env.OPENAI_API_KEY?.trim(),latencyMs:Date.now()-started}
 }
}

async function assertBrief(store:CloudStore,projectId:string,brief:Phase1Brief){
 const ids=[...brief.productIds,...brief.referenceIds]
 if(ids.length>5||new Set(ids).size!==ids.length)throw Error('Use up to five distinct product/reference images combined.')
 await store.assertAssets(projectId,ids)
}
async function assertIdle(store:CloudStore,projectId:string){
 if((await store.jobs()).some(j=>j.projectId===projectId&&['submitting','queued','running'].includes(j.state)))throw Error('This project already has an active request. Wait for it to finish.')
}
async function phaseProject(store:CloudStore,projectId:string):Promise<Phase1Project>{
 const root=await store.require('projects',projectId)
 return await store.get<Phase1Project>('phase1_projects',projectId)||{id:projectId,name:root.name,brief:{...EMPTY_PHASE1_BRIEF,goal:root.goal||EMPTY_PHASE1_BRIEF.goal,productIds:[],referenceIds:[]},latestThinkerId:null,createdAt:root.createdAt,updatedAt:root.updatedAt}
}
export async function saveProject(store:CloudStore,args:unknown):Promise<Phase1Project>{
 const a=z.object({projectId:recordId.optional(),brief:briefSchema}).parse(args),stamp=now()
 let root:any
 if(a.projectId){root=await store.require('projects',a.projectId);await assertIdle(store,root.id)}
 else{if(a.brief.productIds.length||a.brief.referenceIds.length)throw Error('Save a project before uploading product or reference images.');root={id:uuid(),name:a.brief.productName||a.brief.creativeRequest.slice(0,70)||'New creation',goal:'',instructions:'',referenceIds:[],createdAt:stamp,updatedAt:stamp};await store.put('projects',root)}
 await assertBrief(store,root.id,a.brief)
 const prior=await phaseProject(store,root.id),next:Phase1Project={...prior,name:root.name,brief:a.brief,updatedAt:stamp}
 await store.put('projects',{...root,goal:a.brief.goal,product:{name:a.brief.productName,description:a.brief.productDescription},audience:a.brief.audience,language:a.brief.language,aspect_ratio:IMAGE_FORMATS.find(f=>f.id===a.brief.format)!.ratio,referenceIds:[...a.brief.productIds,...a.brief.referenceIds],updatedAt:stamp})
 return store.put('phase1_projects',next)
}
function generationStatement(store:CloudStore,g:Phase1Generation){
 const outputKey=g.assetId?store.key(g.assetId):null
 return store.env.DB.prepare('INSERT INTO synapse_generations(owner,id,project_id,type,status,thinker_model,image_model,original_input,concept,prompt,output_r2_key,error_message,value,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET status=excluded.status,concept=excluded.concept,prompt=excluded.prompt,output_r2_key=excluded.output_r2_key,error_message=excluded.error_message,value=excluded.value,updated_at=excluded.updated_at').bind(store.owner,g.id,g.projectId,g.type,g.status,g.thinkerModel,g.imageModel,JSON.stringify(g.brief),g.thinkerOutput?JSON.stringify(g.thinkerOutput):g.concept?JSON.stringify(g.concept):null,g.prompt,outputKey,g.error,JSON.stringify(g),g.createdAt,g.updatedAt)
}
async function generation(store:CloudStore,id:string):Promise<Phase1Generation>{
 const row=await store.env.DB.prepare('SELECT value FROM synapse_generations WHERE owner=? AND id=?').bind(store.owner,id).first<{value:string}>()
 if(!row)throw Error('This creation is unavailable in your private workspace.')
 return JSON.parse(row.value)
}
export async function savePrompt(store:CloudStore,args:unknown):Promise<Phase1Generation>{
 const a=z.object({generationId:recordId,prompt:z.string().trim().min(1).max(20000)}).parse(args)
 const g=await generation(store,a.generationId);await assertIdle(store,g.projectId)
 if(g.status!=='ready')throw Error('Wait until the prompt is ready before editing it.')
 const project=await phaseProject(store,g.projectId)
 await store.put('phase1_projects',{...project,editablePrompt:a.prompt,promptSourceId:g.id,updatedAt:now()})
 if(g.type==='thinker'){g.prompt=a.prompt;g.updatedAt=now();await generationStatement(store,g).run()}
 return g
}
async function ownedParent(store:CloudStore,id:string|undefined,projectId:string){
 if(!id)throw Error('Develop and review an image prompt with the Thinker first.')
 const g=await generation(store,id)
 if(g.projectId!==projectId||g.status!=='ready'||!g.concept)throw Error('Choose a completed creative direction from this project.')
 return g
}
async function references(store:CloudStore,projectId:string,ids:string[]){
 await store.assertAssets(projectId,ids)
 const content:{type:'input_image';image_url:string}[]=[];let total=0
 for(const id of ids){
  const asset=await store.require('assets',id),object=await store.env.MEDIA.get(store.key(id))
  if(!object)throw Error('A reference is missing from persistent storage. Upload it again.')
  total+=object.size;if(total>MAX_IMAGE_BYTES)throw Error('Combined image references must fit within 5 MB.')
  const bytes=new Uint8Array(await object.arrayBuffer());imageDimensions(bytes)
  content.push({type:'input_image',image_url:'data:'+asset.mime+';base64,'+bytesBase64(bytes)})
 }
 return content
}
function thinkerInput(brief:Phase1Brief):ProjectInput{return ProjectInputSchema.parse(projectInputFromBrief(brief))}
function referenceMetadata(store:CloudStore,brief:Phase1Brief,input:ProjectInput):ProjectInput{const origin=store.env.SYNAPSE_PUBLIC_ORIGIN||'https://synapse-ai.invalid';return {...input,...(brief.productIds[0]?{productImageUrl:origin+'/api/assets/'+brief.productIds[0]}:{}),...([...brief.productIds.slice(1),...brief.referenceIds].length?{referenceImageUrls:[...brief.productIds.slice(1),...brief.referenceIds].map(id=>origin+'/api/assets/'+id)}:{})}}
async function commit(store:CloudStore,job:CloudJob,g:Phase1Generation,patch:Partial<CloudJob>,extra:any[]=[]){
 const next={...job,...patch,updatedAt:now()},value={...g,status:next.state==='submitting'?'queued':next.state,error:next.error,updatedAt:next.updatedAt} as Phase1Generation
 await store.env.DB.batch([store.env.DB.prepare('UPDATE synapse_jobs SET state=?,value=?,next_poll=?,lease_until=? WHERE owner=? AND id=?').bind(next.state,JSON.stringify(next),next.nextPoll,next.leaseUntil,store.owner,next.id),generationStatement(store,value),...extra])
 return {job:next,generation:value}
}
async function start(store:CloudStore,type:'thinker'|'image',project:Phase1Project,requestId:string,params:any,createPayload:(job:CloudJob)=>Promise<any>){
 requireOpenAI(store.env)
 const old=(await store.jobs()).find(j=>j.requestId===requestId)
 if(old){if(old.projectId!==project.id||old.params.phase1Type!==type)throw Error('This request identifier belongs to another operation.');return generation(store,old.id)}
 await assertIdle(store,project.id)
 let created
 try{created=await store.createJob(type==='thinker'?'script':'image',project.id,requestId,{...params,phase1:true,phase1Type:type})}
 catch(e){if(e instanceof Error&&/unique|constraint/i.test(e.message))throw Error('This project already has an active request. Check status before retrying.');throw e}
 if(!created.created)return generation(store,created.job.id)
 let job=created.job
 const models=phase1Models(store.env)
 let g:Phase1Generation={id:job.id,projectId:project.id,type,status:'queued',stage:type==='thinker'?'Synapse is building your creative direction...':'Creating your image...',error:null,brief:params.brief,prompt:params.prompt||'',concept:params.concept||null,...(params.thinkerOutput?{thinkerOutput:params.thinkerOutput}:{}),thinkerModel:models.thinker,imageModel:models.image,assetId:null,createdAt:job.createdAt,updatedAt:job.updatedAt,...(params.parentId?{parentId:params.parentId}:{})}
 await generationStatement(store,g).run()
 try{
  const payload=await createPayload(job),response=await openaiRequest(store.env,'responses',payload)
  if(typeof response.id!=='string'||!response.id)throw new OpenAIError('OpenAI accepted no usable response ID. Check provider history before retrying.','provider_response_error',false)
  job={...job,providerId:response.id}
  const saved=await commit(store,job,g,{providerId:response.id,state:'queued',leaseUntil:0,nextPoll:Date.now()+3000})
  job=saved.job;g=saved.generation
  // Only ingest an already-completed response. Never wait for generation in a request.
  if(response.status==='completed'){return (await completeResponse(store,job,g,response)).generation}
  if(['failed','incomplete','cancelled'].includes(response.status))throw new OpenAIError(safe(store.env,String(response.error?.message||'OpenAI did not complete this request. '+(response.incomplete_details?.reason||''))),String(response.error?.code||'provider_incomplete'),true)
 }catch(e){
  const definite=e instanceof OpenAIError?e.definite:!job.providerId
  const message=safe(store.env,e instanceof Error?e.message:'The request could not be submitted.')
  const saved=await commit(store,job,g,{state:definite?'failed':job.providerId?'running':'needs_review',error:message,leaseUntil:0,nextPoll:Date.now()+15000});g=saved.generation
 }
 return g
}
export async function startThinker(store:CloudStore,args:unknown):Promise<Phase1Generation>{
 const a=z.object({projectId:recordId.optional(),requestId:recordId,brief:briefSchema,input:ProjectInputSchema.optional(),action:z.enum(['create','improve','regenerate']),prompt:z.string().max(20000).optional(),parentId:recordId.optional()}).parse(args)
 requireOpenAI(store.env)
 if(!a.brief.creativeRequest)throw Error('Describe the creative image you want to create.')
 const previous=(await store.jobs()).find(j=>j.requestId===a.requestId)
 if(previous){if(!previous.params.phase1||previous.params.phase1Type!=='thinker'||(a.projectId&&previous.projectId!==a.projectId))throw Error('This request identifier belongs to another operation.');return generation(store,previous.id)}
 const requestInput=referenceMetadata(store,a.brief,thinkerInput(a.brief))
 const project=await saveProject(store,{projectId:a.projectId,brief:a.brief})
 let parent:Phase1Generation|null=null
 if(a.parentId)parent=await ownedParent(store,a.parentId,project.id)
 if(a.action==='improve'&&!a.prompt?.trim())throw Error('Write or select a prompt to improve.')
 return start(store,'thinker',project,a.requestId,{brief:a.brief,requestInput,repairAttempts:0,prompt:a.prompt||'',action:a.action,parentId:a.parentId},async job=>{
  const refs=await references(store,project.id,[...a.brief.productIds,...a.brief.referenceIds])
  const payload=buildThinkerRequest(requestInput,phase1Models(store.env).thinker,{refs})
  payload.input[0].content.unshift({type:'input_text',text:JSON.stringify({action:a.action,editable_prompt:a.prompt||'',previous_concept:parent?.thinkerOutput||parent?.concept||null})})
  return {...payload,background:true,store:true,metadata:{synapse_generation:job.id,synapse_project:project.id,phase:'thinker'}}
 })
}
export async function startImage(store:CloudStore,args:unknown):Promise<Phase1Generation>{
 const a=z.object({projectId:recordId,requestId:recordId,prompt:z.string().trim().min(1).max(20000),format,productIds:z.array(recordId).max(5),referenceIds:z.array(recordId).max(5),parentId:recordId.optional(),action:z.enum(['generate','regenerate','variation'])}).parse(args)
 requireOpenAI(store.env)
 const project=await phaseProject(store,a.projectId),parent=await ownedParent(store,a.parentId,a.projectId)
 const brief={...project.brief,format:a.format,productIds:a.productIds,referenceIds:a.referenceIds}
 await assertBrief(store,a.projectId,brief)
 if(a.action==='variation'&&(parent.type!=='image'||!parent.assetId))throw Error('Select a completed generated image to create a variation.')
 const refIds=[...a.productIds,...a.referenceIds]
 if(a.action==='variation'&&!refIds.includes(parent.assetId!))refIds.push(parent.assetId!)
 return start(store,'image',project,a.requestId,{brief,prompt:a.prompt,concept:parent.concept,thinkerOutput:parent.thinkerOutput,parentId:parent.id,action:a.action},async job=>{
  const refs=await references(store,project.id,refIds),models=phase1Models(store.env),ratio=IMAGE_FORMATS.find(f=>f.id===a.format)!.ratio
  return {model:models.thinker,background:true,store:true,reasoning:{effort:'low'},max_output_tokens:2000,instructions:'Execute the approved image prompt faithfully using the image_generation tool exactly once. Do not produce a video, substitute stock media or generate an additional concept. Uploaded product images are authoritative; preserve packaging, labels, colors and realistic proportions. For a creator face, follow this exact visual rule: The creator should have a relaxed, authentic expression with slightly parted lips showing a subtle, natural hint of realistic, softly shaded teeth (never overly bright or glowing white). Preserve natural mouth shadows and avoid a broad smile or wide-open jaw. '+(a.action==='variation'?'Create a distinct visual variation using the last image as the visual source; preserve product identity.':''),input:[{role:'user',content:[{type:'input_text',text:a.prompt+'\nFinal composition aspect ratio: '+ratio+'. Preserve all essential product and subject details inside the frame.'},...refs]}],tools:[{type:'image_generation',model:models.image,action:a.action==='variation'?'edit':'generate',size:PHASE1_SIZES[a.format],quality:'medium',output_format:'jpeg',output_compression:80}],tool_choice:{type:'image_generation'},max_tool_calls:1,metadata:{synapse_generation:job.id,synapse_project:project.id,phase:'image'}}
 })
}

async function repairThinker(store:CloudStore,job:CloudJob,g:Phase1Generation,input:ProjectInput,response:any,reason:string):Promise<{job:CloudJob;generation:Phase1Generation}>{
 const saved=await commit(store,job,{...g,stage:'Refining the creative direction...'},{state:'submitting',providerId:null,params:{...job.params,repairAttempts:1,previousResponseId:job.providerId},leaseUntil:Date.now()+60000,nextPoll:Date.now()+30000})
 job=saved.job;g=saved.generation
 try{
  const refs=await references(store,g.projectId,[...g.brief.productIds,...g.brief.referenceIds])
  const payload=buildThinkerRequest(input,g.thinkerModel,{correction:reason,previousOutput:response,refs})
  const result=await openaiRequest(store.env,'responses',{...payload,background:true,store:true,metadata:{synapse_generation:job.id,synapse_project:g.projectId,phase:'thinker-repair'}})
  if(typeof result.id!=='string'||!result.id)throw new OpenAIError('The correction returned no usable response ID. Check provider history.','provider_response_error',false)
  job={...job,providerId:result.id}
  const accepted=await commit(store,job,g,{state:'queued',providerId:result.id,leaseUntil:0,nextPoll:Date.now()+3000})
  job=accepted.job;g=accepted.generation
  if(result.status==='completed')return await completeResponse(store,job,g,result)
  return accepted
 }catch(error){
  const definite=error instanceof OpenAIError?error.definite:!job.providerId
  return commit(store,job,g,{state:definite?'failed':job.providerId?'running':'needs_review',error:safe(store.env,error instanceof Error?error.message:'Thinker correction failed.'),leaseUntil:0,nextPoll:Date.now()+15000})
 }
}

async function completeResponse(store:CloudStore,job:CloudJob,g:Phase1Generation,response:any):Promise<{job:CloudJob;generation:Phase1Generation}>{
 if(response.status!=='completed')throw new OpenAIError('The provider has not completed this request.','provider_incomplete',false)
 if(g.type==='thinker'){
  const input:ProjectInput=job.params.requestInput||referenceMetadata(store,g.brief,thinkerInput(normalizePhase1Brief(g.brief)))
  let output:ReturnType<typeof parseThinkerResponse>
  try{output=parseThinkerResponse(response,input)}catch(error){
   if(error instanceof ThinkerInvalidOutputError&&error.repairable&&!(job.params.repairAttempts>0))return repairThinker(store,job,g,input,response,error.repairReason)
   throw new OpenAIError(error instanceof Error?error.message:'The Thinker JSON could not be validated.','THINKER_INVALID_OUTPUT',true)
  }
  const c=output.creative_direction,legacy:ThinkerOutput={concept:{title:c.hook.slice(0,200),direction:c.concept,visual_style:c.visual_style,composition:input.format+' UGC frame with natural product placement and useful negative space.',lighting:c.lighting_direction,camera:c.camera_direction},image_prompt:output.visual_track.image_prompt,product_requirements:output.generation_constraints.preserve_product_identity?['Preserve product geometry, label layout, colors and proportions.']:[],reference_instructions:input.productImageUrl||input.referenceImageUrls?.length?['Use the supplied product/reference images as the identity source.']:[]}
  const project=await phaseProject(store,g.projectId),next={...project,latestThinkerId:g.id,editablePrompt:output.visual_track.image_prompt,promptSourceId:g.id,updatedAt:now()}
  const statement=store.env.DB.prepare('INSERT INTO synapse_records(owner,collection,id,value,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(owner,collection,id) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(store.owner,'phase1_projects',project.id,JSON.stringify(next),next.updatedAt)
  return commit(store,job,{...g,concept:legacy,thinkerOutput:output,prompt:output.visual_track.image_prompt,stage:'Thinker generated ✓'},{state:'ready',result:{concept:true},error:null,leaseUntil:0},[statement])
 }
 const images=(response.output||[]).filter((x:any)=>x.type==='image_generation_call'&&typeof x.result==='string'&&x.result)
 if(images.length!==1)throw new OpenAIError('OpenAI completed without exactly one new generated image. No sample or stock image was substituted.','missing_image_output',true)
 let bytes:Uint8Array,info:ReturnType<typeof imageDimensions>
 try{bytes=base64Bytes(images[0].result);if(bytes.length>MAX_IMAGE_BYTES)throw Error('The generated image exceeds the 5 MB MVP limit.');info=imageDimensions(bytes)}catch(e){throw new OpenAIError(e instanceof Error?e.message:'The generated image could not be read.','invalid_image_output',true)}
 const expected=PHASE1_SIZES[g.brief.format].split('x').map(Number)
 if(info.width!==expected[0]||info.height!==expected[1])throw new OpenAIError('OpenAI returned unexpected dimensions. The requested aspect ratio was not preserved. Review the provider result before retrying.','unexpected_image_dimensions',true)
 const asset={id:g.id,projectId:g.projectId,name:'Synapse-'+g.brief.format+'-'+g.id.slice(0,8)+'.jpg',mime:info.mime,size:bytes.length,kind:'image',origin:'openai',generationId:g.id,width:info.width,height:info.height,createdAt:now()}
 // Deterministic R2 key makes interrupted storage ingestion retryable without duplicates.
 await store.env.MEDIA.put(store.key(asset.id),bytes,{httpMetadata:{contentType:asset.mime},customMetadata:{filename:asset.name,generation:g.id,origin:'openai'}})
 const statement=store.env.DB.prepare('INSERT INTO synapse_records(owner,collection,id,value,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(owner,collection,id) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(store.owner,'assets',asset.id,JSON.stringify(asset),asset.createdAt)
 return commit(store,job,{...g,assetId:asset.id,width:info.width,height:info.height,stage:'Image ready'},{state:'ready',result:{assetId:asset.id,width:info.width,height:info.height},error:null,leaseUntil:0},[statement])
}

/** Operator-armed recovery for the confirmed Workers construction failure only.
 * The marker is not accepted by any customer route. Persist the attempt before
 * sending so an interrupted recovery can never automatically submit twice. */
async function recoverUnsentThinker(store:CloudStore,job:CloudJob,g:Phase1Generation){
 const proof=job.params.transportRecovery
 if(job.kind!=='script'||g.type!=='thinker'||proof!=='workers-redirect-20261015'||job.params.transportRecoveryAttempted||!job.error?.includes('TypeError: Invalid redirect value, must be one of "follow" or "manual"'))return null
 const saved=await commit(store,job,{...g,stage:'Resuming your creative direction...'},{state:'submitting',error:null,params:{...job.params,transportRecoveryAttempted:true,transportRecoveryOriginalError:job.error},leaseUntil:Date.now()+60000,nextPoll:Date.now()+30000})
 job=saved.job;g=saved.generation
 try{
  const input=ProjectInputSchema.parse(job.params.requestInput)
  const refs=await references(store,g.projectId,[...g.brief.productIds,...g.brief.referenceIds])
  const parent=job.params.parentId?await ownedParent(store,job.params.parentId,g.projectId):null
  const payload=buildThinkerRequest(input,g.thinkerModel,{refs})
  payload.input[0].content.unshift({type:'input_text',text:JSON.stringify({action:job.params.action,editable_prompt:job.params.prompt||'',previous_concept:parent?.thinkerOutput||parent?.concept||null})})
  const response=await openaiRequest(store.env,'responses',{...payload,background:true,store:true,metadata:{synapse_generation:job.id,synapse_project:g.projectId,phase:'thinker'}})
  if(typeof response.id!=='string'||!response.id)throw new OpenAIError('No usable provider response ID was returned. Check provider history before retrying.','provider_response_error',false)
  job={...job,providerId:response.id}
  const accepted=await commit(store,job,g,{state:'queued',providerId:response.id,leaseUntil:0,nextPoll:Date.now()+3000})
  job=accepted.job;g=accepted.generation
  return response.status==='completed'?await completeResponse(store,job,g,response):accepted
 }catch(error){
  const definite=error instanceof OpenAIError?error.definite:!job.providerId
  return commit(store,job,g,{state:definite?'failed':job.providerId?'running':'needs_review',error:safe(store.env,error instanceof Error?error.message:'Recovery could not be confirmed.'),leaseUntil:0,nextPoll:Date.now()+15000})
 }
}

export async function advancePhase1(store:CloudStore,job:CloudJob):Promise<CloudJob>{
 if(!job.params.phase1||!['submitting','queued','running'].includes(job.state)||!await store.claim(job))return job
 job=await store.job(job.id)||job
 const g=await generation(store,job.id)
 if(!job.providerId){const recovery=await recoverUnsentThinker(store,job,g);if(recovery)return recovery.job}
 if(!job.providerId)return (await commit(store,job,g,{state:'needs_review',error:'Submission ended before its provider ID was saved. Check provider history before retrying.',leaseUntil:0})).job
 if(Date.now()-Date.parse(job.createdAt)>24*3600*1000)return (await commit(store,job,g,{state:'needs_review',error:'This request needs review after 24 hours. Check provider history before resubmitting.',leaseUntil:0})).job
 try{
  const response=await openaiRequest(store.env,'responses/'+encodeURIComponent(job.providerId))
  if(['failed','incomplete','cancelled'].includes(response.status))throw new OpenAIError(safe(store.env,String(response.error?.message||'OpenAI did not complete this request. '+(response.incomplete_details?.reason||''))),String(response.error?.code||'provider_incomplete'),true)
  if(response.status==='completed')return (await completeResponse(store,job,g,response)).job
  return (await commit(store,job,g,{state:'running',error:null,leaseUntil:0,nextPoll:Date.now()+5000})).job
 }catch(e){
  const definite=e instanceof OpenAIError&&e.definite,message=safe(store.env,e instanceof Error?e.message:'Status or storage is unavailable. Synapse will check again without resubmitting generation.')
  return (await commit(store,job,g,{state:definite?'failed':'running',error:message,leaseUntil:0,nextPoll:Date.now()+15000})).job
 }
}
export async function phase1State(store:CloudStore):Promise<Phase1State>{
 const jobs=await store.jobs(),due=jobs.find(j=>j.params.phase1&&['queued','running','submitting'].includes(j.state)&&j.nextPoll<=Date.now()&&j.leaseUntil<Date.now())
 if(due)await advancePhase1(store,due)
 const roots=await store.all('projects'),saved=await store.all<Phase1Project>('phase1_projects')
 const projects=roots.map(root=>saved.find(p=>p.id===root.id)||{id:root.id,name:root.name,brief:{...EMPTY_PHASE1_BRIEF,productIds:[],referenceIds:[]},latestThinkerId:null,createdAt:root.createdAt,updatedAt:root.updatedAt}).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))
 const rows=await store.env.DB.prepare('SELECT value FROM synapse_generations WHERE owner=? ORDER BY created_at DESC LIMIT 100').bind(store.owner).all<{value:string}>()
 return {projects,generations:rows.results.map(r=>JSON.parse(r.value)),configured:!!store.env.OPENAI_API_KEY,enabled:enabled(store.env),models:phase1Models(store.env),maxUploadBytes:MAX_IMAGE_BYTES}
}

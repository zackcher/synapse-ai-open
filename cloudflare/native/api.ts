import { resolveKlingMotionModel } from '../../src/shared/kling-model'
import { z } from 'zod'
import { CloudStore } from './store'
import { now,uuid } from './types'
import { DEFAULT_SESSION,DEFAULT_SETTINGS } from '../../src/shared/types'
import type { Project } from '../../src/shared/types'
import { blankUgc,PRESENTERS } from '../../src/shared/ugc'
import type { UgcProject } from '../../src/shared/ugc'
import { IMAGE_FORMATS } from '../../src/shared/image'
import { scenesFor,workflow } from './creative'
import { base64Bytes,imageView,videoView,submit,refresh } from './jobs'
import { putImage,putVideo } from './media'
const id=z.string().uuid()
const projectArg=z.object({projectId:id})
const short=z.string().trim().max(700)
function configuredModels(store:CloudStore){return (store.env.SYNAPSE_IMAGE_MODELS||'gpt-image-1.5').split(',').map(v=>v.trim()).filter(v=>/^gpt-image-[a-z0-9.-]+$/.test(v)).slice(0,5)}
export async function idle(store:CloudStore,projectId:string){if((await store.jobs()).some(j=>j.projectId===projectId&&['submitting','queued','running'].includes(j.state)))throw Error('Wait for the active job before changing this project.')}
async function ugc(store:CloudStore,projectId:string){await store.require('projects',projectId);return await store.get<UgcProject>('ugc',projectId)||await store.put('ugc',blankUgc(projectId))}
async function saveUgc(store:CloudStore,project:UgcProject){project.updatedAt=now();project.creative=workflow(project);return store.put('ugc',project)}
function invalidate(project:UgcProject){project.videoPath=null;project.videoFingerprint=null;project.sample=false;project.step='Configure'}
export async function command(store:CloudStore,name:string,args:unknown,origin:string):Promise<any>{
 if(store.env.SYNAPSE_ACTIVE_PHASE==='image-mvp'&&(name==='image.start'||name==='image.useInVideo'||(name.startsWith('ugc.')&&name!=='ugc.get')))throw Error('Coming Soon: video modules are not connected in Phase 1. Use Brief, Thinker and Generate image.')
 switch(name){
 case 'workspace.info':return {owner:store.owner}
 case 'snapshot':{
  if(!await store.get('workspaces','current'))await store.put('workspaces',{id:'current',owner:store.owner,createdAt:now()})
  const [projects,assets,tasks,outputs,runs,session]=await Promise.all([store.all('projects'),store.all('assets'),store.all('tasks'),store.all('outputs'),store.all('runs'),store.get('sessions','current')])
  return {projects,assets,tasks,outputs,runs,session:session||DEFAULT_SESSION,dataPath:'Cloudflare D1 + private R2',settings:{...DEFAULT_SETTINGS,image:{...DEFAULT_SETTINGS.image,model:configuredModels(store)[0]},keys:{text:!!store.env.SYNAPSE_TEXT_KEY,image:!!(store.env.SYNAPSE_IMAGE_KEY||store.env.SYNAPSE_TEXT_KEY),jev:false},secureStorage:true,generationEnabled:store.env.SYNAPSE_ENABLE_GENERATION==='true'}}
 }
 case 'project.create':{
  const a=z.object({name:z.string().trim().min(1).max(150),goal:z.string().max(20000).optional()}).parse(args)
  const project:Project={id:uuid(),name:a.name,goal:a.goal||'',instructions:'',referenceIds:[],createdAt:now(),updatedAt:now()}
  return store.put('projects',project)
 }
 case 'project.update':{
  const a=z.object({id,name:z.string().trim().min(1).max(150),goal:z.string().max(20000),instructions:z.string().max(50000),referenceIds:z.array(id).max(30)}).parse(args)
  const p=await store.require('projects',a.id);await idle(store,p.id);await store.assertAssets(p.id,a.referenceIds)
  return store.put('projects',{...p,...a,updatedAt:now()})
 }
 case 'session.update':{
  const a=z.object({view:z.enum(['home','projects','library','history','settings','task']).optional(),projectId:id.nullable().optional(),taskId:id.nullable().optional(),homeDraft:z.string().max(200000).optional(),mode:z.enum(['Create','Ask','Analyze','Decide']).optional()}).parse(args)
  if(a.projectId)await store.require('projects',a.projectId)
  const session={...(await store.get('sessions','current')||DEFAULT_SESSION),...a,id:'current'}
  return store.put('sessions',session)
 }
 case 'assets.import':{
  const a=z.object({projectId:id,files:z.array(z.object({name:z.string().min(1).max(255).refine(v=>!/[\\/]/.test(v)),base64:z.string().max(7*1024*1024)})).max(1)}).parse(args)
  await store.require('projects',a.projectId);const assets=[],errors=[]
  for(const file of a.files){try{assets.push(await putImage(store,a.projectId,file.name,base64Bytes(file.base64)))}catch(e){errors.push(file.name+': '+(e instanceof Error?e.message:'Upload failed.'))}}
  return {assets,errors}
 }
 case 'asset.preview':{
  const a=z.object({id,projectId:id}).parse(args);await store.assertAssets(a.projectId,[a.id]);return '/api/assets/'+a.id
 }
 case 'asset.download':{
  const a=z.object({id}).parse(args),asset=await store.require('assets',a.id);return {filename:asset.name,url:'/api/assets/'+a.id+'?download=1'}
 }
 case 'image.state':{
  const jobs=await refresh(store,'image',origin)
  return {jobs:jobs.map(imageView),models:configuredModels(store).map(id=>({id,label:id==='gpt-image-1.5'?'GPT Image 1.5':id})),enabled:store.env.SYNAPSE_ENABLE_GENERATION==='true',configured:!!(store.env.SYNAPSE_IMAGE_KEY||store.env.SYNAPSE_TEXT_KEY),maxUploadBytes:5*1024*1024}
 }
 case 'image.start':{
  const a=z.object({requestId:id,projectId:id,prompt:z.string().trim().min(1).max(12000),model:z.string().max(80),format:z.enum(['portrait','square','story','landscape']),referenceIds:z.array(id).max(4),productIds:z.array(id).max(4)}).parse(args)
  await store.require('projects',a.projectId);await store.assertAssets(a.projectId,[...a.referenceIds,...a.productIds])
  if(!configuredModels(store).includes(a.model))throw Error('Select a model configured on the Worker.')
  return imageView(await submit(store,'image',a.projectId,a.requestId,a))
 }
 case 'image.useInVideo':{
  const a=z.object({assetId:id}).parse(args),asset=await store.require('assets',a.assetId)
  if(asset.kind!=='image')throw Error('Select an image for the video.')
  const p:Project={id:uuid(),name:'Video · '+asset.name.slice(0,60),goal:'',instructions:'',referenceIds:[],createdAt:now(),updatedAt:now()};await store.put('projects',p)
  const original=await store.env.MEDIA.get(store.key(asset.id));if(!original)throw Error('The selected image is missing from R2. Upload it again.')
  const copy={...asset,id:uuid(),projectId:p.id,createdAt:now()};await store.env.MEDIA.put(store.key(copy.id),original.body,{httpMetadata:{contentType:asset.mime}});await store.put('assets',copy)
  await saveUgc(store,{...blankUgc(p.id),productImageId:copy.id});return p
 }
 case 'ugc.get':{
  const {projectId}=projectArg.parse(args),jobs=await refresh(store,undefined,origin),project=await ugc(store,projectId)
  const latest=jobs.filter(j=>j.projectId===projectId&&j.kind!=='image').at(-1)
  return {project,job:latest?videoView(latest):null,generationEnabled:store.env.SYNAPSE_ENABLE_GENERATION==='true',hasTextKey:!!store.env.SYNAPSE_TEXT_KEY,hasImageKey:!!(store.env.SYNAPSE_IMAGE_KEY||store.env.SYNAPSE_TEXT_KEY),hasVideoKey:!!(store.env.SYNAPSE_KLING_ACCESS_KEY&&store.env.SYNAPSE_KLING_SECRET_KEY),models:{script:store.env.SYNAPSE_SCRIPT_MODEL||'gpt-4.1-mini',image:configuredModels(store)[0],video:store.env.SYNAPSE_KLING_MODEL||'kling-v3'},capabilities:{backend:'cloudflare',languages:['English','Spanish'],sceneRegeneration:false,captions:!!store.env.SYNAPSE_SHOTSTACK_KEY,offerOverlay:!!store.env.SYNAPSE_SHOTSTACK_KEY,scriptAsync:true,maxUploadBytes:5*1024*1024}}
 }
 case 'ugc.update':{
  const a=z.object({projectId:id,draft:z.object({productImageId:id.nullable(),productName:short,facts:z.array(short).max(5),price:short,offer:short,cta:short,presenterId:z.enum(['mira','noah','aya']),style:z.enum(['Product spotlight','Problem → solution','Everyday routine']),language:z.enum(['English','French','Arabic','Spanish'])})}).parse(args)
  await idle(store,a.projectId);let p=await ugc(store,a.projectId)
  if(a.draft.productImageId)await store.assertAssets(a.projectId,[a.draft.productImageId])
  const productChanged=['productImageId','productName','facts','price','offer','cta'].some(k=>JSON.stringify((p as any)[k])!==JSON.stringify((a.draft as any)[k]))
  const configChanged=p.presenterId!==a.draft.presenterId||p.style!==a.draft.style||p.language!==a.draft.language
  const changed=productChanged||configChanged
  p={...p,...a.draft,factsConfirmed:productChanged?false:p.factsConfirmed,scenes:changed?[]:p.scenes,step:productChanged?'Product':configChanged?'Configure':p.step,videoPath:changed?null:p.videoPath,videoFingerprint:changed?null:p.videoFingerprint,sample:changed?false:p.sample}
  return saveUgc(store,p)
 }
 case 'ugc.confirm':{
  const {projectId}=projectArg.parse(args);await idle(store,projectId);const p=await ugc(store,projectId)
  if(!p.productImageId||!p.productName||!p.facts.filter(Boolean).length||!p.offer||!p.cta)throw Error('Add a product image, product name, confirmed fact, offer and CTA.')
  await store.assertAssets(projectId,[p.productImageId]);p.factsConfirmed=true;p.step='Configure';return saveUgc(store,p)
 }
 case 'ugc.configure':{
  const {projectId}=projectArg.parse(args);await idle(store,projectId);const p=await ugc(store,projectId);if(!p.factsConfirmed||p.scenes.length!==3)throw Error('Confirm the product and review all three script scenes.');p.step='Generate';return saveUgc(store,p)
 }
 case 'ugc.manualScript':{
  const {projectId}=projectArg.parse(args);await idle(store,projectId);const p=await ugc(store,projectId)
  if(!p.factsConfirmed)throw Error('Confirm the product facts first.')
  invalidate(p);p.scenes=scenesFor(p);return saveUgc(store,p)
 }
 case 'ugc.script':{
  const a=z.object({projectId:id,requestId:id.optional()}).parse(args),p=await ugc(store,a.projectId)
  if(!p.factsConfirmed)throw Error('Confirm product facts before writing the script.')
  await idle(store,p.id);invalidate(p);await saveUgc(store,p)
  await submit(store,'script',p.id,a.requestId||uuid(),{script:true})
  return p
 }
 case 'ugc.scene.update':{
  const a=z.object({projectId:id,index:z.number().int().min(0).max(2),patch:z.object({title:z.string().trim().min(1).max(120),narration:z.string().trim().min(1).max(700),visualPrompt:z.string().trim().min(1).max(1200)})}).parse(args)
  await idle(store,a.projectId);const p=await ugc(store,a.projectId);if(!p.scenes[a.index])throw Error('Create a script before editing scenes.')
  invalidate(p);p.scenes[a.index]={...p.scenes[a.index],...a.patch,status:'draft',clipPath:null};return saveUgc(store,p)
 }
 case 'ugc.start':{
  if(store.env.SYNAPSE_KLING_MODEL!==undefined&&resolveKlingMotionModel(store.env.SYNAPSE_KLING_MODEL).model){
   throw Error('Use the Video stage to generate Kling 4.0 speech. The old video command does not support this model.')
  }
  const a=z.object({projectId:id,requestId:id.optional(),sceneIndex:z.number().optional(),providerImage:z.string().max(7*1024*1024).optional()}).parse(args)
  const p=await ugc(store,a.projectId)
  if(a.sceneIndex!==undefined)throw Error('Individual scene regeneration is unavailable for this provider. Generate a new full video.')
  if(!p.factsConfirmed||p.scenes.length!==3||p.scenes.some(s=>!s.narration||!s.visualPrompt))throw Error('Confirm the product and complete all three script scenes.')
  if(!['English','Spanish'].includes(p.language))throw Error('This provider-native audio integration currently supports English or Spanish.')
  if(p.scenes.some(s=>s.narration.split(/\s+/).length>18))throw Error('Keep each five-second spoken line to 18 words or fewer, then save the script.')
  await store.assertAssets(p.id,[p.productImageId!])
  const job=await submit(store,'video',p.id,a.requestId||uuid(),{phase:'generation'},a.providerImage)
  if(['queued','running'].includes(job.state)){p.videoPath=null;p.videoFingerprint=null;p.sample=false;p.step='Generate';await saveUgc(store,p)}
  return videoView(job)
 }
 case 'ugc.sample':{
  const existing=(await store.all<UgcProject>('ugc')).find(p=>p.sample&&p.videoPath);if(existing)return existing
  const p:Project={id:uuid(),name:'Everyday bottle · Sample',goal:'Prebuilt sample. No paid generation.',instructions:'Fictional demonstration product and offer.',referenceIds:[],createdAt:now(),updatedAt:now()};await store.put('projects',p)
  const photo=await store.env.ASSETS.fetch(new Request(origin+'/samples/sample-product.png') as any) as unknown as Response
  if(!photo.ok)throw Error('The prebuilt sample image is missing from Static Assets. Run the production build.')
  const asset=await putImage(store,p.id,'Sample illustrated bottle.png',new Uint8Array(await photo.arrayBuffer()))
  const video=await store.env.ASSETS.fetch(new Request(origin+'/samples/synapse-sample-15s.mp4') as any) as unknown as Response
  if(!video.ok)throw Error('The prebuilt sample video is missing from Static Assets. Run the production build.')
  await putVideo(store,p.id,video)
  const project:UgcProject={...blankUgc(p.id),sample:true,productImageId:asset.id,productName:'Everyday bottle',facts:['Made for your daily routine','Illustrated sample product','Fictional demonstration offer'],price:'$28',offer:'10% off',cta:'Shop now',factsConfirmed:true,style:'Everyday routine',step:'Review'}
  project.scenes=scenesFor(project,[{title:'The introduction',narration:'Meet the everyday bottle.',visualPrompt:'Centered product silhouette.'},{title:'The everyday moment',narration:'Made for your daily routine.',visualPrompt:'Closer product detail.'},{title:'The invitation',narration:'Save ten percent. Shop now.',visualPrompt:'Hold the offer.'}]).map((s,index)=>({...s,status:'ready',captions:[{text:s.narration,start:0.7,end:4.8}]}))
  const {job}=await store.createJob('video',p.id,uuid(),{phase:'sample'});await store.saveJob(job,{state:'ready',result:{video:true,edited:true,sample:true},leaseUntil:0})
  project.videoWidth=720;project.videoHeight=1280;project.videoPath='/api/ugc/'+p.id+'/video';project.videoFingerprint=job.id;project.creative=workflow(project,true,true);return store.put('ugc',project)
 }
 default:throw Error('This command is unavailable in the Cloudflare two-studio application.')
 }
}

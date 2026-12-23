import { SignJWT } from 'jose'
import type { Env } from './types'
import type { UgcProject } from '../../src/shared/ugc'
import { PRESENTERS } from '../../src/shared/ugc'
import { IMAGE_FORMATS } from '../../src/shared/image'
export class ProviderError extends Error { constructor(message:string,readonly definite=false){super(message)} }
export async function providerRequest(base:string,path:string,key:string,body?:unknown,header='Authorization'){
 const url=new URL(base.replace(/\/$/,'')+'/'+path)
 if(url.protocol!=='https:'||url.username||url.password)throw new ProviderError('Configure a secure provider endpoint.',true)
 let response:Response
 try{response=await fetch(url,{method:body===undefined?'GET':'POST',headers:{[header]:header==='Authorization'?'Bearer '+key:key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual',signal:AbortSignal.timeout(20000)})}
 catch{throw new ProviderError('Provider submission or status request timed out. Review the provider dashboard before submitting again.')}
 if(response.status>=300&&response.status<400)throw new ProviderError('The provider returned an unexpected redirect. Credentials were not forwarded; inspect provider status before retrying.')
 if(!response.ok)throw new ProviderError('Provider returned HTTP '+response.status+'. Check the configured model, account balance and credentials.',response.status>=400&&response.status<500&&response.status!==408)
 return response.json() as Promise<any>
}
export function openai(env:Env,kind:'image'|'script'){
 const key=kind==='image'?(env.SYNAPSE_IMAGE_KEY||env.SYNAPSE_TEXT_KEY):env.SYNAPSE_TEXT_KEY
 if(!key)throw new ProviderError('Add the '+(kind==='image'?'SYNAPSE_IMAGE_KEY or SYNAPSE_TEXT_KEY':'SYNAPSE_TEXT_KEY')+' Worker secret.',true)
 if(kind==='image'&&!env.SYNAPSE_IMAGE_KEY&&new URL(env.SYNAPSE_IMAGE_BASE_URL||'https://api.openai.com/v1').origin!==new URL(env.SYNAPSE_TEXT_BASE_URL||'https://api.openai.com/v1').origin)throw new ProviderError('Separate image providers require a separate SYNAPSE_IMAGE_KEY.',true)
 return {key,base:kind==='image'?(env.SYNAPSE_IMAGE_BASE_URL||'https://api.openai.com/v1'):(env.SYNAPSE_TEXT_BASE_URL||'https://api.openai.com/v1')}
}
export function imagePayload(env:Env,params:any,references:string[]){
 const format=IMAGE_FORMATS.find(f=>f.id===params.format)!
 return {model:env.SYNAPSE_IMAGE_RESPONSE_MODEL||'gpt-4.1',background:true,store:true,input:[{role:'user',content:[{type:'input_text',text:params.prompt+'\nCompose for '+format.ratio+' aspect ratio. Keep the subject and all essential details inside the frame. References are supplied in order: inspiration followed by product images. Preserve the actual product.'},...references.map(image_url=>({type:'input_image',image_url}))]}],tools:[{type:'image_generation',model:params.model,size:format.providerSize,quality:'medium',output_format:'jpeg',output_compression:80}],tool_choice:{type:'image_generation'}}
}
export function scriptPayload(env:Env,project:UgcProject){
 return {model:env.SYNAPSE_SCRIPT_MODEL||'gpt-4.1-mini',background:true,store:true,input:[{role:'user',content:[{type:'input_text',text:'Create a grounded 15-second UGC ad in '+project.language+'. Return exactly 3 five-second scenes. Each spoken line must fit 5 seconds. Only use confirmed facts. Product: '+project.productName+'. Facts: '+project.facts.filter(Boolean).join('; ')+'. Offer: '+project.offer+'. CTA: '+project.cta+'. Concept: '+project.style+'. For each scene provide title, narration and visualPrompt. Presenter is a fictional adult; avoid naming real people.'}]}],text:{format:{type:'json_schema',name:'ugc_script',strict:true,schema:{type:'object',properties:{scenes:{type:'array',minItems:3,maxItems:3,items:{type:'object',properties:{title:{type:'string'},narration:{type:'string'},visualPrompt:{type:'string'}},required:['title','narration','visualPrompt'],additionalProperties:false}}},required:['scenes'],additionalProperties:false}}}}
}
export async function klingToken(env:Env){
 if(env.USE_MOCK_ETAPE_2!=='false')throw new ProviderError('Étape 2 is mock-only. Kling requests are disabled.',true)
 if(!env.SYNAPSE_KLING_ACCESS_KEY||!env.SYNAPSE_KLING_SECRET_KEY)throw new ProviderError('Configure SYNAPSE_KLING_ACCESS_KEY and SYNAPSE_KLING_SECRET_KEY in Cloudflare secrets.',true)
 const t=Math.floor(Date.now()/1000)
 return new SignJWT({iss:env.SYNAPSE_KLING_ACCESS_KEY,exp:t+1800,nbf:t-5}).setProtectedHeader({alg:'HS256',typ:'JWT'}).sign(new TextEncoder().encode(env.SYNAPSE_KLING_SECRET_KEY))
}
export function klingPayload(env:Env,project:UgcProject,image:string){
 const presenter=PRESENTERS.find(p=>p.id===project.presenterId)!
 return {model_name:env.SYNAPSE_KLING_MODEL||'kling-v3',image,duration:'15',mode:'pro',sound:'on',multi_shot:true,shot_type:'customize',multi_prompt:project.scenes.map(s=>({index:s.index+1,duration:'5',prompt:presenter.prompt+' '+s.visualPrompt+' Product: '+project.productName+'. Preserve the supplied product identity. Spoken dialogue in '+project.language+': '+s.narration+'. Natural synchronized speech, no unlicensed music. Vertical composition; do not add text overlays.'}))}
}
export function editingPayload(project:UgcProject,sourceUrl:string){
 return {timeline:{tracks:[{clips:[{asset:{type:'rich-caption',src:'alias://main',font:{family:'Roboto',size:44,weight:700,color:'#ffffff'},stroke:{width:3,color:'#000000'},animation:{style:'none'}},start:0,length:15,width:640,height:160,fit:'none',position:'bottom',offset:{y:0.1}}]},{clips:project.scenes.map(s=>({asset:{type:'rich-text',text:s.overlay,font:{family:'Roboto',size:44,weight:700,color:'#ffffff'},background:{color:'#171918',opacity:0.85,borderRadius:8},padding:16},start:s.start,length:s.duration,width:640,height:144,fit:'none',position:'top',offset:{y:-0.06}}))},{clips:[{alias:'main',asset:{type:'video',src:sourceUrl,volume:1},start:0,length:15,fit:'contain'}]}]},output:{format:'mp4',size:{width:720,height:1280},fps:24}}
}

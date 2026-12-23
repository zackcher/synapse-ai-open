import type { Fetcher, R2Bucket } from "@cloudflare/workers-types"
import { createRemoteJWKSet, jwtVerify } from 'jose'
interface Env {
 ASSETS: Fetcher; MEDIA: R2Bucket
 SYNAPSE_SERVICE_TOKEN:string; RENDER_SERVICE_URL:string
 ACCESS_TEAM_DOMAIN:string; ACCESS_AUD:string
 SYNAPSE_TEXT_KEY?:string; SYNAPSE_IMAGE_KEY?:string; SYNAPSE_VIDEO_KEY?:string
 SYNAPSE_ENABLE_GENERATION?:string; SYNAPSE_IMAGE_MODEL?:string; SYNAPSE_IMAGE_MODELS?:string
 SYNAPSE_TEXT_BASE_URL?:string; SYNAPSE_IMAGE_BASE_URL?:string; SYNAPSE_VIDEO_BASE_URL?:string
 SYNAPSE_VIDEO_MODEL?:string; SYNAPSE_TRANSCRIBE_MODEL?:string
}
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
export function equalSecret(a:string,b:string){if(!a||!b||a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0}
const jwks=new Map<string,ReturnType<typeof createRemoteJWKSet>>()
async function owner(request:Request,env:Env){
 if(!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN||'')||!env.ACCESS_AUD)throw new Error('Configure Cloudflare Access before using this application.')
 const token=request.headers.get('Cf-Access-Jwt-Assertion')
 if(!token)throw new Error('Sign in through Cloudflare Access, then reload Synapse.')
 const issuer='https://'+env.ACCESS_TEAM_DOMAIN
 if(!jwks.has(issuer))jwks.set(issuer,createRemoteJWKSet(new URL(issuer+'/cdn-cgi/access/certs')))
 const {payload}=await jwtVerify(token,jwks.get(issuer)!,{issuer,audience:env.ACCESS_AUD})
 if(!payload.sub)throw new Error('The sign-in token has no user identity.')
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(payload.sub))
 return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')
}
function internal(request:Request,env:Env){return equalSecret(request.headers.get('Authorization')?.replace(/^Bearer /,'')||'',env.SYNAPSE_SERVICE_TOKEN)}
function providerConfig(env:Env,origin:string){
 const key=env.SYNAPSE_SERVICE_TOKEN
 return {
  SYNAPSE_ENABLE_GENERATION:env.SYNAPSE_ENABLE_GENERATION||'false',
  SYNAPSE_TEXT_KEY:env.SYNAPSE_TEXT_KEY?key:'',
  SYNAPSE_IMAGE_KEY:env.SYNAPSE_IMAGE_KEY||env.SYNAPSE_TEXT_KEY?key:'',
  SYNAPSE_VIDEO_KEY:env.SYNAPSE_VIDEO_KEY?key:'',
  SYNAPSE_TEXT_BASE_URL:origin+'/internal/provider/text',
  SYNAPSE_IMAGE_BASE_URL:origin+'/internal/provider/image',
  SYNAPSE_VIDEO_BASE_URL:origin+'/internal/provider/video',
  SYNAPSE_IMAGE_MODEL:env.SYNAPSE_IMAGE_MODEL||'gpt-image-1.5',
  SYNAPSE_IMAGE_MODELS:env.SYNAPSE_IMAGE_MODELS||env.SYNAPSE_IMAGE_MODEL||'gpt-image-1.5',
  SYNAPSE_VIDEO_MODEL:env.SYNAPSE_VIDEO_MODEL||'dreamina-seedance-2-0-260128',
  SYNAPSE_TRANSCRIBE_MODEL:env.SYNAPSE_TRANSCRIBE_MODEL||'whisper-1'
 }
}
export async function handle(request:Request,env:Env):Promise<Response>{
 const url=new URL(request.url)
 if(url.pathname.startsWith('/internal/')){
  if(!internal(request,env))return json({ok:false,error:'Unauthorized service request.'},401)
  if(url.pathname==='/internal/config'&&request.method==='GET')return json(providerConfig(env,url.origin))
  const media=url.pathname.match(/^\/internal\/media\/([a-f0-9]{64})\/(assets\/[a-f0-9-]{36}|ugc\/[a-f0-9-]{36}\/video)$/)
  if(media&&request.method==='PUT'){
   const length=Number(request.headers.get('content-length')||0)
   if(!length||length>100*1024*1024)return json({ok:false,error:'Invalid media size.'},413)
   const type=request.headers.get('content-type')||''
   if(!['image/png','image/jpeg','image/webp','video/mp4'].includes(type))return json({ok:false,error:'Unsupported media.'},415)
   await env.MEDIA.put(media[1]+'/'+media[2],request.body as any,{httpMetadata:{contentType:type},customMetadata:{version:request.headers.get('X-Synapse-Media-Version')||''}})
   return json({ok:true})
  }
  const match=url.pathname.match(/^\/internal\/provider\/(text|image|video)\/(.+)$/)
  if(match){
   if(env.SYNAPSE_ENABLE_GENERATION!=='true')return json({error:{message:'Generation is disabled on the Cloudflare Worker.'}},403)
   const [,kind,path]=match
   const allowed=kind==='text'?/^(responses|chat\/completions|audio\/transcriptions|models)$/:kind==='image'?/^(images\/generations|images\/edits|models)$/:/^api\/v1\/contents\/generations\/tasks(?:\/[A-Za-z0-9_-]{3,150})?$/
   if(!allowed.test(path)||!['GET','POST'].includes(request.method))return json({error:{message:'Unsupported provider operation.'}},404)
   const base=kind==='text'?(env.SYNAPSE_TEXT_BASE_URL||'https://api.openai.com/v1'):kind==='image'?(env.SYNAPSE_IMAGE_BASE_URL||'https://api.openai.com/v1'):(env.SYNAPSE_VIDEO_BASE_URL||'https://operator.las.ap-southeast-1.bytepluses.com')
   const key=kind==='text'?env.SYNAPSE_TEXT_KEY:kind==='image'?(env.SYNAPSE_IMAGE_KEY||env.SYNAPSE_TEXT_KEY):env.SYNAPSE_VIDEO_KEY
   if(!key||!base.startsWith('https://'))return json({error:{message:'Configure the provider secret and HTTPS endpoint on the Worker.'}},503)
   if(kind==='image'&&!env.SYNAPSE_IMAGE_KEY&&new URL(base).origin!==new URL(env.SYNAPSE_TEXT_BASE_URL||'https://api.openai.com/v1').origin)return json({error:{message:'Separate image providers require a separate image key.'}},503)
   const response=await fetch(base.replace(/\/+$/,'')+'/'+path,{method:request.method,headers:{Authorization:'Bearer '+key,...(request.headers.get('content-type')?{'Content-Type':request.headers.get('content-type')!}:{})},body:request.method==='POST'?request.body:undefined,redirect:'error'})
   if(!response.ok)return json({error:{message:'Provider returned HTTP '+response.status+'. Check model access, billing and server configuration.'}},response.status)
   return new Response(response.body,{status:response.status,headers:{'Content-Type':response.headers.get('content-type')||'application/json','Cache-Control':'no-store'}})
  }
  return json({ok:false,error:'Unknown internal route.'},404)
 }
 if(url.pathname.startsWith('/api/')){
  let user:string
  try{user=await owner(request,env)}catch(e){return json({ok:false,error:e instanceof Error?e.message:'Sign-in required.'},401)}
  if(request.method!=='GET'&&request.headers.get('Origin')!==url.origin)return json({ok:false,error:'Same-origin requests only.'},403)
  if(request.headers.get('X-Synapse-Web')!=='1')return json({ok:false,error:'Invalid application request.'},403)
  if(!env.RENDER_SERVICE_URL?.startsWith('https://'))return json({ok:false,error:'Configure RENDER_SERVICE_URL for the persistent rendering service.'},503)
  if(!(url.pathname==='/api/command'&&request.method==='POST')&&!(/^\/api\/ugc\/[a-f0-9-]{36}\/(video|scene\/[012])$/.test(url.pathname)&&request.method==='GET'))return json({ok:false,error:'Unknown API route.'},404)
  const video=url.pathname.match(/^\/api\/ugc\/([a-f0-9-]{36})\/video$/)
  if(video&&request.method==='GET'){
    const statusResponse=await fetch(env.RENDER_SERVICE_URL.replace(/\/$/,'')+'/api/command',{method:'POST',headers:{Authorization:'Bearer '+env.SYNAPSE_SERVICE_TOKEN,'X-Synapse-Owner':user,'X-Synapse-Web':'1','Content-Type':'application/json'},body:JSON.stringify({command:'ugc.get',args:{projectId:video[1]}}),redirect:'error'})
    const status=await statusResponse.json() as {ok?:boolean;value?:{project?:{videoPath?:string|null;videoFingerprint?:string|null};job?:{status?:string}}}
    if(!statusResponse.ok||!status.ok||!status.value?.project?.videoPath||status.value.job?.status!=='ready')return json({ok:false,error:'No current verified MP4 is available. Review the latest job.'},404)
    const saved=await env.MEDIA.get(user+'/ugc/'+video[1]+'/video')
    if(saved&&saved.customMetadata?.version===status.value.project.videoFingerprint)return new Response(saved.body as unknown as ReadableStream,{headers:{'Content-Type':'video/mp4','Content-Length':String(saved.size),'Content-Disposition':'attachment; filename="synapse-ugc.mp4"','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}})
  }
  const response=await fetch(env.RENDER_SERVICE_URL.replace(/\/$/,'')+url.pathname,{method:request.method,headers:{Authorization:'Bearer '+env.SYNAPSE_SERVICE_TOKEN,'X-Synapse-Owner':user,'X-Synapse-Web':'1','Content-Type':request.headers.get('content-type')||'application/json'},body:request.method==='POST'?request.body:undefined,redirect:'error'})
  const headers=new Headers(response.headers);headers.set('Cache-Control','no-store');headers.delete('set-cookie')
  return new Response(response.body,{status:response.status,headers})
 }
 return env.ASSETS.fetch(request as any) as unknown as Promise<Response>
}
export default {async fetch(request:Request,env:Env){try{return await handle(request,env)}catch{return json({ok:false,error:'The production service is unavailable. Retry shortly or ask the administrator to check the Worker and renderer logs.'},502)}}}

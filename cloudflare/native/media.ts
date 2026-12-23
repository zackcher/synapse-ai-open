import type { R2Bucket } from '@cloudflare/workers-types'
import type { Asset } from '../../src/shared/types'
import type { Env } from './types'
import { MAX_IMAGE_BYTES, now, uuid } from './types'
import type { CloudStore } from './store'

const MAX_VIDEO_BYTES = 100 * 1024 * 1024
const RANGE_BYTES = 1024 * 1024
function u32(b:Uint8Array,p:number):number { return ((b[p]*0x1000000)+(b[p+1]<<16)+(b[p+2]<<8)+b[p+3])>>>0 }
function le32(b:Uint8Array,p:number):number { return ((b[p+3]*0x1000000)+(b[p+2]<<16)+(b[p+1]<<8)+b[p])>>>0 }
function tag(b:Uint8Array,p:number,t:string):boolean { return p+4<=b.length && b[p]===t.charCodeAt(0) && b[p+1]===t.charCodeAt(1) && b[p+2]===t.charCodeAt(2) && b[p+3]===t.charCodeAt(3) }
function dimensions(width:number,height:number,mime:string) { if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>16384||height>16384)throw Error('The image dimensions are invalid or exceed 16384 pixels.');return {width,height,mime} }
/** Reads format headers only. Image decoding and export run in the browser. */
export function imageDimensions(b:Uint8Array):{width:number;height:number;mime:string} {
 if(b.length>=33 && b[0]===137 && tag(b,1,'PNG\r') && b[5]===10 && b[6]===26 && b[7]===10 && u32(b,8)===13 && tag(b,12,'IHDR'))return dimensions(u32(b,16),u32(b,20),'image/png')
 if(b.length>=4&&b[0]===255&&b[1]===216){
  let p=2
  while(p+4<=b.length){
   if(b[p++]!==255)throw Error('The JPEG header is invalid.')
   while(b[p]===255)p++
   const marker=b[p++]
   if(marker===217||marker===218)break
   if(marker===1||(marker>=208&&marker<=215))continue
   if(p+2>b.length)break
   const length=(b[p]<<8)|b[p+1]
   if(length<2||p+length>b.length)break
   if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&length>=8)return dimensions((b[p+5]<<8)|b[p+6],(b[p+3]<<8)|b[p+4],'image/jpeg')
   p+=length
  }
 }
 if(b.length>=20&&tag(b,0,'RIFF')&&tag(b,8,'WEBP')){
  const end=Math.min(b.length,le32(b,4)+8)
  let p=12
  while(p+8<=end){
   const size=le32(b,p+4),s=p+8
   if(s+size>end)break
   if(tag(b,p,'VP8X')&&size>=10)return dimensions(1+b[s+4]+(b[s+5]<<8)+(b[s+6]<<16),1+b[s+7]+(b[s+8]<<8)+(b[s+9]<<16),'image/webp')
   if(tag(b,p,'VP8 ')&&size>=10&&b[s+3]===157&&b[s+4]===1&&b[s+5]===42)return dimensions((b[s+6]|(b[s+7]<<8))&16383,(b[s+8]|(b[s+9]<<8))&16383,'image/webp')
   if(tag(b,p,'VP8L')&&size>=5&&b[s]===47)return dimensions(1+b[s+1]+((b[s+2]&63)<<8),1+(b[s+2]>>6)+(b[s+3]<<2)+((b[s+4]&15)<<10),'image/webp')
   p=s+size+(size&1)
  }
 }
 throw Error('Upload a valid PNG, JPEG or WebP image.')
}
export async function putImage(store:CloudStore,projectId:string,name:string,bytes:Uint8Array):Promise<Asset & {width:number;height:number}> {
 if(!bytes.byteLength||bytes.byteLength>MAX_IMAGE_BYTES)throw Error('Images must be 5 MB or smaller for this MVP.')
 const info=imageDimensions(bytes),id=uuid()
 const asset={id,projectId,name:name.replace(/[\r\n]/g,' ').slice(0,180)||'Image',mime:info.mime,size:bytes.byteLength,kind:'image' as const,createdAt:now(),width:info.width,height:info.height}
 await store.env.MEDIA.put(store.key(id),bytes,{httpMetadata:{contentType:info.mime},customMetadata:{filename:asset.name}})
 try{return await store.put('assets',asset)}catch(error){await store.env.MEDIA.delete(store.key(id));throw error}
}
export function videoKey(store:CloudStore,projectId:string):string { return store.owner+'/ugc/'+projectId+'/video.mp4' }
/** Copies the provider stream into R2 without buffering or decoding the video. */
export async function putVideo(store:CloudStore,projectId:string,response:Response):Promise<{key:string;size:number}> {
 if(!response.ok||!response.body)throw Error('The provider video could not be downloaded. Retry the job status.')
 const mime=(response.headers.get('content-type')||'').split(';')[0].trim()
 if(mime!=='video/mp4'&&mime!=='application/octet-stream')throw Error('The provider must return an MP4 video.')
 const size=Number(response.headers.get('content-length'))
 if(!Number.isSafeInteger(size)||size<16||size>MAX_VIDEO_BYTES)throw Error('The provider video must include a valid Content-Length and be 100 MB or smaller.')
 const key=videoKey(store,projectId)
 await store.env.MEDIA.put(key,response.body as any,{httpMetadata:{contentType:'video/mp4'},customMetadata:{filename:'synapse-video.mp4'}})
 return {key,size}
}

type Atom={start:number;body:number;end:number;type:number}
function atoms(bytes:Uint8Array,start:number,end:number):Atom[] {
 const result:Atom[]=[]
 let p=start
 while(p+8<=end&&result.length<4096){
  let size=u32(bytes,p),header=8
  if(size===1){
   if(p+16>end)throw Error('Incomplete MP4 atom.')
   const high=u32(bytes,p+8),low=u32(bytes,p+12)
   size=high*0x100000000+low;header=16
  }else if(size===0)size=end-p
  if(!Number.isSafeInteger(size)||size<header||p+size>end)throw Error('Incomplete MP4 metadata. Use a provider MP4 with a complete moov atom in the first or last 1 MB.')
  result.push({start:p,body:p+header,end:p+size,type:u32(bytes,p+4)});p+=size
 }
 if(result.length===4096)throw Error('The MP4 metadata has too many atoms.')
 return result
}
function findMoov(bytes:Uint8Array):Atom|null {
 // Numeric matching avoids allocating strings while scanning a bounded R2 range.
 for(let p=4;p+4<=bytes.length;p++){
  if(bytes[p]!==109||bytes[p+1]!==111||bytes[p+2]!==111||bytes[p+3]!==118)continue
  const start=p-4;let size=u32(bytes,start),header=8
  if(size===1&&start+16<=bytes.length){size=u32(bytes,start+8)*0x100000000+u32(bytes,start+12);header=16}
  if(Number.isSafeInteger(size)&&size>=header&&start+size<=bytes.length)return {start,body:start+header,end:start+size,type:0x6d6f6f76}
 }
 return null
}
export type VideoMetadata={duration:number;width:number;height:number;hasAudio:boolean}
export function mp4Metadata(bytes:Uint8Array):VideoMetadata {
 const moov=findMoov(bytes)
 if(!moov)throw Error('Complete MP4 metadata was not found in the first or last 1 MB.')
 let duration=0,width=0,height=0,hasAudio=false
 for(const atom of atoms(bytes,moov.body,moov.end)){
  if(atom.type===0x6d766864){
   const v=bytes[atom.body],offset=atom.body+(v===1?20:12)
   if(v>1||offset+(v===1?12:8)>atom.end)throw Error('The MP4 duration metadata is invalid.')
   const scale=u32(bytes,offset),ticks=v===1?u32(bytes,offset+4)*0x100000000+u32(bytes,offset+8):u32(bytes,offset+4)
   if(!scale||!Number.isSafeInteger(ticks))throw Error('The MP4 duration metadata is invalid.')
   duration=ticks/scale
  }
  if(atom.type!==0x7472616b)continue
  let trackWidth=0,trackHeight=0,handler=0
  for(const child of atoms(bytes,atom.body,atom.end)){
   if(child.type===0x746b6864&&child.end-child.body>=84){trackWidth=u32(bytes,child.end-8)/65536;trackHeight=u32(bytes,child.end-4)/65536}
   if(child.type===0x6d646961)for(const media of atoms(bytes,child.body,child.end))if(media.type===0x68646c72&&media.body+12<=media.end)handler=u32(bytes,media.body+8)
  }
  if(handler===0x736f756e)hasAudio=true
  if(handler===0x76696465){width=trackWidth;height=trackHeight}
 }
 if(!duration||!width||!height)throw Error('The MP4 must contain readable duration and video track dimensions.')
 return {duration,width,height,hasAudio}
}
/** Checks container metadata only; this is not a frame decode or caption sync check. */
export async function inspectVideo(store:CloudStore,projectId:string,key=videoKey(store,projectId)):Promise<VideoMetadata> {
 if(key!==videoKey(store,projectId))throw Error('This video is unavailable in your account.')
 const head=await store.env.MEDIA.head(key)
 if(!head||head.size<16||head.size>MAX_VIDEO_BYTES)throw Error('The stored MP4 is unavailable or exceeds the MVP size limit.')
 const length=Math.min(RANGE_BYTES,head.size)
 const first=await store.env.MEDIA.get(key,{range:{offset:0,length}})
 if(!first)throw Error('The stored video is unavailable.')
 let metadata:VideoMetadata
 try{metadata=mp4Metadata(new Uint8Array(await first.arrayBuffer()))}catch(error){
  if(head.size<=RANGE_BYTES)throw error
  const last=await store.env.MEDIA.get(key,{range:{offset:head.size-length,length}})
  if(!last)throw error
  metadata=mp4Metadata(new Uint8Array(await last.arrayBuffer()))
 }
 if(Math.abs(metadata.duration-15)>0.3)throw Error('The provider returned '+metadata.duration.toFixed(2)+' seconds. This MVP requires a 15-second video.')
 if(Math.abs(metadata.width/metadata.height-9/16)>0.005)throw Error('The provider video must be vertical 9:16.')
 if(!metadata.hasAudio)throw Error('The provider video has no audio track. Enable native audio and retry.')
 return metadata
}
export async function serveObject(bucket:R2Bucket,key:string,request:Request):Promise<Response> {
 const head=await bucket.head(key)
 if(!head)return new Response('This media is unavailable.',{status:404})
 const headers=new Headers({'Content-Type':head.httpMetadata?.contentType||'application/octet-stream','Cache-Control':'private, max-age=60','Accept-Ranges':'bytes','ETag':head.httpEtag,'X-Content-Type-Options':'nosniff'})
 if(request.headers.get('if-none-match')===head.httpEtag)return new Response(null,{status:304,headers})
 if(new URL(request.url).searchParams.has('download'))headers.set('Content-Disposition','attachment; filename="'+(head.customMetadata?.filename||'synapse-media').replace(/["\r\n\\]/g,'_')+'"')
 const range=request.headers.get('range')
 let offset=0,length=head.size,status=200
 if(range){
  const match=/^bytes=(\d*)-(\d*)$/.exec(range)
  if(!match||(!match[1]&&!match[2]))return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+head.size}})
  if(!match[1]){length=Math.min(Number(match[2]),head.size);offset=head.size-length}
  else{offset=Number(match[1]);const end=match[2]?Math.min(Number(match[2]),head.size-1):head.size-1;length=end-offset+1}
  if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||offset>=head.size||length<1)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+head.size}})
  status=206;headers.set('Content-Range','bytes '+offset+'-'+(offset+length-1)+'/'+head.size)
 }
 headers.set('Content-Length',String(length))
 if(request.method==='HEAD')return new Response(null,{status,headers})
 const object=await bucket.get(key,status===206?{range:{offset,length}}:undefined)
 if(!object)return new Response('This media is unavailable.',{status:404})
 return new Response(object.body as any,{status,headers})
}
const ownerPattern=/^[a-f0-9]{64}$/
const projectPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
async function signature(env:Env,owner:string,projectId:string,exp:number):Promise<string>{
 if(!env.SYNAPSE_MEDIA_SIGNING_KEY||env.SYNAPSE_MEDIA_SIGNING_KEY.length<32)throw Error('Configure SYNAPSE_MEDIA_SIGNING_KEY with at least 32 characters for external editing.')
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.SYNAPSE_MEDIA_SIGNING_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 const bytes=new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode('synapse-render-source\n'+owner+'\n'+projectId+'\n'+exp)))
 return Array.from(bytes,v=>v.toString(16).padStart(2,'0')).join('')
}
export async function createSignedMediaUrl(env:Env,origin:string,owner:string,projectId:string,expiresAtUnixSeconds:number):Promise<string>{
 const nowSeconds=Math.floor(Date.now()/1000)
 if(!ownerPattern.test(owner)||!projectPattern.test(projectId)||!Number.isSafeInteger(expiresAtUnixSeconds)||expiresAtUnixSeconds<=nowSeconds||expiresAtUnixSeconds>nowSeconds+3600)throw Error('Invalid media signing request.')
 const base=new URL(origin)
 if(base.protocol!=='https:'||base.username||base.password)throw Error('External editing requires an HTTPS application origin.')
 const sig=await signature(env,owner,projectId,expiresAtUnixSeconds)
 return base.origin+'/api/render-source/'+owner+'/'+projectId+'?expires='+expiresAtUnixSeconds+'&signature='+sig
}
export async function verifySignedMediaUrl(env:Env,url:URL):Promise<{owner:string;projectId:string}|null>{
 const match=/^\/api\/render-source\/([^/]+)\/([^/]+)$/.exec(url.pathname),exp=Number(url.searchParams.get('expires')),given=url.searchParams.get('signature')||'',current=Math.floor(Date.now()/1000)
 if(!match||!ownerPattern.test(match[1])||!projectPattern.test(match[2])||!Number.isSafeInteger(exp)||exp<=current||exp>current+3600||!/^[a-f0-9]{64}$/.test(given))return null
 try{const expected=await signature(env,match[1],match[2],exp);let difference=0;for(let i=0;i<64;i++)difference|=expected.charCodeAt(i)^given.charCodeAt(i);return difference===0?{owner:match[1],projectId:match[2]}:null}catch{return null}
}

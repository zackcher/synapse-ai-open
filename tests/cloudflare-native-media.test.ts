import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { imageDimensions, mp4Metadata, putImage, putVideo, inspectVideo, serveObject, createSignedMediaUrl, verifySignedMediaUrl } from '../cloudflare/native/media'
import type { CloudStore } from '../cloudflare/native/store'
import type { Env } from '../cloudflare/native/types'

function atom(type:string,...parts:Uint8Array[]):Uint8Array{
 const size=8+parts.reduce((n,p)=>n+p.length,0),result=new Uint8Array(size)
 new DataView(result.buffer).setUint32(0,size);result.set(new TextEncoder().encode(type),4)
 let offset=8;for(const p of parts){result.set(p,offset);offset+=p.length}
 return result
}
function fixture(duration=15,width=720,height=1280,audio=true,version=0){
 const mvhd=new Uint8Array(version?32:20),view=new DataView(mvhd.buffer);mvhd[0]=version
 if(version){view.setUint32(20,1000);view.setBigUint64(24,BigInt(duration*1000))}else{view.setUint32(12,1000);view.setUint32(16,duration*1000)}
 const track=(type:string)=>{
  const tkhd=new Uint8Array(84),tv=new DataView(tkhd.buffer);tv.setUint32(76,width*65536);tv.setUint32(80,height*65536)
  const hdlr=new Uint8Array(12);hdlr.set(new TextEncoder().encode(type),8)
  return atom('trak',atom('tkhd',tkhd),atom('mdia',atom('hdlr',hdlr)))
 }
 return atom('moov',atom('mvhd',mvhd),track('vide'),...(audio?[track('soun')]:[]))
}
function fakeStore(){
 const objects=new Map<string,{bytes:Uint8Array;httpMetadata:any;customMetadata:any}>(),records:any[]=[]
 const MEDIA={
  async put(key:string,value:Uint8Array|ReadableStream,options:any={}){
   const bytes=value instanceof Uint8Array?value:new Uint8Array(await new Response(value instanceof Uint8Array?new Uint8Array(value).buffer:value).arrayBuffer())
   objects.set(key,{bytes,httpMetadata:options.httpMetadata||{},customMetadata:options.customMetadata||{}})
   return {}
  },
  async delete(key:string){objects.delete(key)},
  async head(key:string){const v=objects.get(key);return v?{size:v.bytes.length,httpMetadata:v.httpMetadata,customMetadata:v.customMetadata,httpEtag:'"test"'}:null},
  async get(key:string,options?:{range:{offset:number;length:number}}){
   const value=objects.get(key);if(!value)return null
   const bytes=options?value.bytes.slice(options.range.offset,options.range.offset+options.range.length):value.bytes
   return {body:new Response(new Uint8Array(bytes).buffer).body,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}
  }
 }
 const store={owner:'a'.repeat(64),env:{MEDIA},key:(id:string)=>'a'.repeat(64)+'/assets/'+id,put:async(_collection:string,value:any)=>{records.push(value);return value}} as unknown as CloudStore
 return {store,MEDIA,objects,records}
}
describe('Worker-native media',()=>{
 it('reads PNG/JPEG/WebP dimensions and rejects invalid headers',()=>{
  const png=new Uint8Array(33);png.set([137,80,78,71,13,10,26,10]);const pv=new DataView(png.buffer);pv.setUint32(8,13);png.set(new TextEncoder().encode('IHDR'),12);pv.setUint32(16,1080);pv.setUint32(20,1350)
  expect(imageDimensions(png)).toEqual({width:1080,height:1350,mime:'image/png'})
  const jpeg=new Uint8Array([255,216,255,192,0,8,8,5,70,4,56,0])
  expect(imageDimensions(jpeg)).toEqual({width:1080,height:1350,mime:'image/jpeg'})
  const webp=new Uint8Array(30);webp.set(new TextEncoder().encode('RIFF'));new DataView(webp.buffer).setUint32(4,22,true);webp.set(new TextEncoder().encode('WEBPVP8X'),8);new DataView(webp.buffer).setUint32(16,10,true);webp[24]=55;webp[25]=4;webp[27]=69;webp[28]=5
  expect(imageDimensions(webp)).toEqual({width:1080,height:1350,mime:'image/webp'})
  const lossless=new Uint8Array(26);lossless.set(new TextEncoder().encode('RIFF'));new DataView(lossless.buffer).setUint32(4,18,true);lossless.set(new TextEncoder().encode('WEBPVP8L'),8);new DataView(lossless.buffer).setUint32(16,5,true);lossless[20]=47;
  expect(imageDimensions(lossless)).toEqual({width:1,height:1,mime:'image/webp'})
  expect(()=>imageDimensions(new Uint8Array([1,2,3]))).toThrow('valid PNG')
 })
 it('stores valid images privately and enforces the upload size cap',async()=>{
  const {store,objects,records}=fakeStore(),bytes=new Uint8Array(readFileSync('samples/output/intro-frame.png'))
  const asset=await putImage(store,'project','Sample image',bytes)
  expect(asset).toMatchObject({mime:'image/png',width:720,height:1280,kind:'image'})
  expect(objects.has(store.key(asset.id))).toBe(true);expect(records).toHaveLength(1)
  await expect(putImage(store,'project','Large',new Uint8Array(5*1024*1024+1))).rejects.toThrow('5 MB')
 })
 it('reads bounded MP4 container metadata including version-one duration',()=>{
  expect(mp4Metadata(fixture())).toEqual({duration:15,width:720,height:1280,hasAudio:true})
  expect(mp4Metadata(fixture(15,720,1280,true,1))).toEqual({duration:15,width:720,height:1280,hasAudio:true})
  const normal=fixture(),extended=new Uint8Array(normal.length+8);new DataView(extended.buffer).setUint32(0,1);extended.set(new TextEncoder().encode('moov'),4);new DataView(extended.buffer).setBigUint64(8,BigInt(extended.length));extended.set(normal.slice(8),16);
  expect(mp4Metadata(extended)).toEqual({duration:15,width:720,height:1280,hasAudio:true})
  expect(()=>mp4Metadata(new Uint8Array([0,1,2]))).toThrow('metadata')
  const broken=fixture();new DataView(broken.buffer).setUint32(8,0xffffff)
  expect(()=>mp4Metadata(broken)).toThrow('Incomplete MP4')
 })
 it('streams the verified sample into R2 and checks its metadata',async()=>{
  const {store}=fakeStore(),bytes=new Uint8Array(readFileSync('samples/output/synapse-sample-15s.mp4'))
  const result=await putVideo(store,'sample',new Response(new Uint8Array(bytes).buffer,{headers:{'Content-Type':'video/mp4','Content-Length':String(bytes.length)}}))
  expect(result.size).toBe(bytes.length)
  expect(await inspectVideo(store,'sample')).toMatchObject({duration:15,width:720,height:1280,hasAudio:true})
 })
 it('loads metadata from the trailing R2 range for non-fast-start videos',async()=>{
  const {store,MEDIA}=fakeStore(),metadata=fixture(),bytes=new Uint8Array(2*1024*1024+metadata.length);bytes.set(metadata,bytes.length-metadata.length);
  await MEDIA.put(store.owner+'/ugc/tail/video.mp4',bytes);
  expect(await inspectVideo(store,'tail')).toMatchObject({duration:15,width:720,height:1280,hasAudio:true});
 })
 it('rejects unsupported provider exports and protects account paths',async()=>{
  const {store,MEDIA}=fakeStore()
  await expect(putVideo(store,'p',new Response(new Uint8Array(fixture()).buffer,{headers:{'Content-Type':'video/mp4'}}))).rejects.toThrow('Content-Length')
  const key=store.owner+'/ugc/p/video.mp4'
  await MEDIA.put(key,fixture(14))
  await expect(inspectVideo(store,'p')).rejects.toThrow('requires a 15-second')
  await MEDIA.put(key,fixture(15,1080,1080))
  await expect(inspectVideo(store,'p')).rejects.toThrow('vertical')
  await MEDIA.put(key,fixture(15,720,1280,false))
  await expect(inspectVideo(store,'p')).rejects.toThrow('no audio')
  await expect(inspectVideo(store,'p','someone-else/video.mp4')).rejects.toThrow('your account')
 })
 it('serves byte ranges, HEAD requests and authenticated attachment responses',async()=>{
  const {MEDIA}=fakeStore();await MEDIA.put('owned',new Uint8Array([1,2,3,4,5]),{httpMetadata:{contentType:'video/mp4'},customMetadata:{filename:'sample.mp4'}})
  const range=await serveObject(MEDIA as any,'owned',new Request('https://synapse.example/api/video',{headers:{Range:'bytes=1-3'}}))
  expect(range.status).toBe(206);expect(range.headers.get('content-range')).toBe('bytes 1-3/5');expect([...new Uint8Array(await range.arrayBuffer())]).toEqual([2,3,4])
  const invalid=await serveObject(MEDIA as any,'owned',new Request('https://synapse.example/api/video',{headers:{Range:'bytes=6-10'}}))
  expect(invalid.status).toBe(416)
  const suffix=await serveObject(MEDIA as any,'owned',new Request('https://synapse.example/api/video',{headers:{Range:'bytes=-2'}}))
  expect([...new Uint8Array(await suffix.arrayBuffer())]).toEqual([4,5])
  const head=await serveObject(MEDIA as any,'owned',new Request('https://synapse.example/api/video?download',{method:'HEAD'}))
  expect(await head.text()).toBe('');expect(head.headers.get('content-disposition')).toContain('sample.mp4')
 })
 it('signs short-lived external-renderer URLs and rejects tampering',async()=>{
  const env={SYNAPSE_MEDIA_SIGNING_KEY:'x'.repeat(32)} as Env,owner='a'.repeat(64),projectId='12345678-1234-4234-8234-123456789012',expires=Math.floor(Date.now()/1000)+300
  const url=new URL(await createSignedMediaUrl(env,'https://synapse.example',owner,projectId,expires))
  expect(await verifySignedMediaUrl(env,url)).toEqual({owner,projectId})
  url.searchParams.set('expires',String(expires+1));expect(await verifySignedMediaUrl(env,url)).toBeNull()
  await expect(createSignedMediaUrl(env,'https://synapse.example',owner,projectId,expires+4000)).rejects.toThrow('Invalid')
 })
})

/**
 * Lossless end-only presentation edit for Kling Avatar's progressive MP4 output.
 * Truncates fixed-order video sample indexes and presentation durations together.
 * Encoded media and the complete AAC track stay byte-identical; no decoding occurs.
 * See https://mpeggroup.github.io/isobmff/group___track.html (MP4GetTrackDuration).
 * Deliberately rejects reordered/B-frames, fragmentation, complex edits and unfamiliar layouts.
 */
export const MAX_AVATAR_FINISH_BYTES = 32 * 1024 * 1024
export type AvatarFinishing = {
 bytes: Uint8Array
 sourceDuration: number
 finalDuration: number
 audioDuration: number
 removedTailSeconds: number
 method: 'mp4-presentation-trim' | 'unchanged'
}
type Box = { type: string; start: number; body: number; end: number }
type TimeField = { offset: number; wide: boolean; scale: number; ticks: number }
const fail = (reason: string): never => { throw Error('Avatar video could not be finished: '+reason+' No generation was retried.') }

export function finishAvatarMp4(input: Uint8Array, expectedDuration: number): AvatarFinishing {
 if (!Number.isFinite(expectedDuration) || expectedDuration < 2 || expectedDuration > 300) fail('the saved recording duration is invalid.')
 if (input.byteLength < 32 || input.byteLength > MAX_AVATAR_FINISH_BYTES) fail('the provider MP4 must be 32 MB or smaller for safe finishing.')
 const view = new DataView(input.buffer, input.byteOffset, input.byteLength)
 const number = (offset: number, wide = false): number => {
  if (offset < 0 || offset+(wide?8:4)>input.length) return fail('truncated MP4 metadata.')
  const n = wide ? Number(view.getBigUint64(offset)) : view.getUint32(offset)
  if (!Number.isSafeInteger(n)) return fail('unsupported MP4 duration or box size.')
  return n
 }
 const boxes = (start: number, end: number): Box[] => {
  const result: Box[] = []
  for (let pos=start; pos<end;) {
   if (pos+8>end || result.length>=4096) fail('invalid MP4 box layout.')
   let size=number(pos),header=8
   if (size===1) { size=number(pos+8,true);header=16 }
   else if (size===0) size=end-pos
   if (size<header || pos+size>end) fail('truncated MP4 box.')
   result.push({type:String.fromCharCode(...input.subarray(pos+4,pos+8)),start:pos,body:pos+header,end:pos+size})
   pos+=size
  }
  return result
 }
 const one = (list: Box[], type: string): Box => {
  const found=list.filter(b=>b.type===type)
  if(found.length!==1) return fail('expected exactly one '+type+' box.')
  return found[0]
 }
 const children = (box: Box) => boxes(box.body,box.end)
 const has = (box: Box, offset: number, length: number) => { if(offset<box.body || offset+length>box.end)fail('incomplete '+box.type+' metadata.') }
 const time = (box: Box, track = false, movieScale = 0): TimeField => {
  has(box,box.body,4)
  const version=input[box.body]
  if(version>1) return fail('unsupported '+box.type+' version.')
  const wide=version===1,offset=box.body+(track?(wide?28:20):(wide?24:16))
  has(box,offset,wide?8:4)
  const scale=track?movieScale:number(offset-4)
  if(!scale || scale>1e9) return fail('invalid MP4 timescale.')
  return {offset,wide,scale,ticks:number(offset,wide)}
 }
 const top=boxes(0,input.length),moov=one(top,'moov')
 if(top.some(b=>b.type==='moof') || moov.end-moov.body>1024*1024 || !top.some(b=>b.type==='mdat'))fail('only progressive MP4 files with bounded metadata are supported.')
 const movieChildren=children(moov)
 if(movieChildren.some(b=>b.type==='mvex'))fail('fragmented MP4 files are not supported.')
 const movie=time(one(movieChildren,'mvhd')),sourceDuration=movie.ticks/movie.scale
 if(sourceDuration<2 || sourceDuration>310)fail('the provider movie duration is invalid.')
 const tracks=movieChildren.filter(b=>b.type==='trak').map(trak=>{
  const parts=children(trak),header=one(parts,'tkhd'),duration=time(header,true,movie.scale)
  if(!(input[header.body+3]&1))fail('disabled tracks are not supported.')
  const mediaParts=children(one(parts,'mdia')),handler=one(mediaParts,'hdlr')
  has(handler,handler.body+8,4)
  const kind=String.fromCharCode(...input.subarray(handler.body+8,handler.body+12))
  const media=time(one(mediaParts,'mdhd')),edit=one(children(one(parts,'edts')),'elst')
  has(edit,edit.body,8)
  const version=input[edit.body],wide=version===1
  if(version>1 || number(edit.body+4)!==1)fail('multiple, empty or unsupported edit lists cannot be safely finished.')
  const offset=edit.body+8,mediaTimeOffset=offset+(wide?8:4),rateOffset=mediaTimeOffset+(wide?8:4)
  has(edit,offset,(wide?16:8)+4)
  if(rateOffset+4!==edit.end || view.getInt16(rateOffset)!==1 || view.getInt16(rateOffset+2)!==0)fail('the provider edit must use natural playback speed.')
  const mediaTime=wide?Number(view.getBigInt64(mediaTimeOffset)):view.getInt32(mediaTimeOffset)
  if(!Number.isSafeInteger(mediaTime)||mediaTime<0||mediaTime/media.scale>1)fail('leading offsets or unusual edit timing require review.')
  const editDuration=number(offset,wide)
  if(!editDuration || Math.abs(duration.ticks-editDuration)>Math.max(2,movie.scale*.002))fail('track and edit durations conflict.')
  const tableParts=children(one(children(one(mediaParts,'minf')),'stbl')),stts=one(tableParts,'stts')
  const stsd=one(tableParts,'stsd');has(stsd,stsd.body,8)
  const descriptions=boxes(stsd.body+8,stsd.end)
  if(input[stsd.body]!==0||number(stsd.body+4)!==1||descriptions.length!==1||!(kind==='vide'?['avc1','avc3']:['mp4a']).includes(descriptions[0].type))fail('only a single clear H.264 video and AAC audio encoding are supported.')
  has(stts,stts.body,8)
  const count=number(stts.body+4)
  if(input[stts.body]!==0 || !count || count>10000 || stts.body+8+count*8!==stts.end)fail('invalid sample timing table.')
  let total=0,frames=0,frameTicks=0
  for(let i=0;i<count;i++){
   const n=number(stts.body+8+i*8),ticks=number(stts.body+12+i*8)
   if(!n||!ticks||!Number.isSafeInteger(total+n*ticks))fail('invalid sample timing.')
   if(kind==='vide'&&frameTicks&&frameTicks!==ticks)fail('variable-rate video requires a different finishing method.')
   total+=n*ticks;frames+=n;frameTicks=ticks
  }
  if(Math.abs(total-media.ticks)>1)fail('sample timing conflicts with the media duration.')
  return {kind,duration,edit:{offset,wide},seconds:editDuration/movie.scale,frameSeconds:frameTicks/media.scale,frames,mediaTime,media,tableParts,stts}
 })
 const videos=tracks.filter(t=>t.kind==='vide'),audios=tracks.filter(t=>t.kind==='soun')
 if(tracks.length!==2||videos.length!==1||audios.length!==1)fail('exactly one video track and one audio track are required.')
 const video=videos[0],audio=audios[0],audioDuration=audio.seconds
 if(Math.abs(audioDuration-expectedDuration)>.15)fail('the returned audio is '+audioDuration.toFixed(3)+'s but the saved recording is '+expectedDuration.toFixed(3)+'s.')
 if(audio.mediaTime+audioDuration*audio.media.scale>audio.media.ticks+audio.media.scale*.003)fail('the audio edit exceeds its saved samples.')
 if(video.frameSeconds<1/120 || video.frameSeconds>.1)fail('the provider video frame rate is unsupported.')
 if(video.seconds<audioDuration-.002 || Math.abs(sourceDuration-Math.max(video.seconds,audio.duration.ticks/movie.scale))>.002)fail('the video ends before the recording or its track durations conflict.')
 if(sourceDuration-audioDuration>5)fail('the extra video is longer than the safe finishing limit.')

 // Chromium does not consistently enforce a shortened edit list. Remove the tail
 // from the video sample indexes too; all original compressed bytes remain in mdat.
 const allowedTables=['stsd','stts','stss','ctts','stsc','stsz','stco','co64','free']
 if(video.tableParts.some(b=>!allowedTables.includes(b.type)))fail('unsupported video sample tables require review.')
 const countOf=(box:Box,entryBytes:number)=>{
  has(box,box.body,8);const count=number(box.body+4)
  if(count>36000||box.body+8+count*entryBytes!==box.end)fail('invalid '+box.type+' entries.')
  return count
 }
 const compositions=video.tableParts.filter(b=>b.type==='ctts')
 if(compositions.length>1)fail('duplicate composition timing.')
 if(compositions.length){
  const c=compositions[0],count=countOf(c,8);let samples=0
  if(input[c.body]>1)fail('unsupported composition timing.')
  for(let i=0;i<count;i++){
   const n=number(c.body+8+i*8),position=c.body+12+i*8,offset=input[c.body]===1?view.getInt32(position):number(position)
   if(!n||offset!==video.mediaTime)fail('reordered video frames require a different finishing method.')
   samples+=n
  }
  if(samples!==video.frames)fail('composition timing conflicts with the frame count.')
 }else if(video.mediaTime!==0)fail('the video start offset requires review.')
 if(Math.abs(video.seconds-video.media.ticks/video.media.scale)>.002)fail('the video sample duration conflicts with its edit.')
 const keep=Math.min(video.frames,Math.ceil(audioDuration/video.frameSeconds-1e-8))
 if(!keep||keep>36000||video.frames>36000)fail('the video frame count exceeds the finishing limit.')
 const finalTicks=Math.max(Math.ceil(keep*video.frameSeconds*movie.scale-1e-7),audio.duration.ticks)
 const finalDuration=finalTicks/movie.scale,removedTailSeconds=Math.max(0,sourceDuration-finalDuration)
 if(keep===video.frames)return {bytes:input,sourceDuration,finalDuration:sourceDuration,audioDuration,removedTailSeconds:0,method:'unchanged'}
 const stsz=one(video.tableParts,'stsz');has(stsz,stsz.body,12)
 const fixedSize=number(stsz.body+4),sampleCount=number(stsz.body+8)
 if(input[stsz.body]!==0||sampleCount!==video.frames||stsz.body+12+(fixedSize?0:sampleCount*4)!==stsz.end)fail('invalid video sample sizes.')
 const sizes=Array.from({length:sampleCount},(_,i)=>fixedSize||number(stsz.body+12+i*4))
 if(sizes.some(n=>!n))fail('empty video samples require review.')
 const offsets=video.tableParts.filter(b=>b.type==='stco'||b.type==='co64')
 if(offsets.length!==1)fail('expected a single video chunk offset table.')
 const offsetsBox=offsets[0],offsetWidth=offsetsBox.type==='co64'?8:4,chunkCount=countOf(offsetsBox,offsetWidth)
 if(input[offsetsBox.body]!==0||!chunkCount)fail('invalid video chunk offsets.')
 const stsc=one(video.tableParts,'stsc'),mapCount=countOf(stsc,12)
 if(input[stsc.body]!==0||!mapCount)fail('invalid video chunk mapping.')
 const mappings=Array.from({length:mapCount},(_,i)=>({first:number(stsc.body+8+i*12),samples:number(stsc.body+12+i*12),description:number(stsc.body+16+i*12)}))
 if(mappings[0].first!==1||mappings.some((m,i)=>!m.samples||m.description!==1||m.first>chunkCount||(i>0&&m.first<=mappings[i-1].first)))fail('invalid video chunk mapping.')
 const retainedOffsets:number[]=[],retainedMap:{first:number;samples:number;description:number}[]=[]
 let sample=0,mapping=0
 const mediaData=top.filter(b=>b.type==='mdat')
 for(let chunk=1;chunk<=chunkCount;chunk++){
  if(mapping+1<mappings.length&&chunk===mappings[mapping+1].first)mapping++
  const n=mappings[mapping].samples,start=number(offsetsBox.body+8+(chunk-1)*offsetWidth,offsetWidth===8)
  if(sample+n>sampleCount)fail('video chunks exceed the frame count.')
  const length=sizes.slice(sample,sample+n).reduce((a,b)=>a+b,0)
  if(!mediaData.some(b=>start>=b.body&&start+length<=b.end))fail('video chunks point outside the saved media.')
  const retained=Math.max(0,Math.min(n,keep-sample))
  if(retained){
   retainedOffsets.push(start)
   if(!retainedMap.length||retainedMap[retainedMap.length-1].samples!==retained)retainedMap.push({first:retainedOffsets.length,samples:retained,description:1})
  }
  sample+=n
 }
 if(sample!==sampleCount)fail('video chunk mapping does not cover its samples.')
 const bytes=input.slice(),out=new DataView(bytes.buffer)
 const write=(field:{offset:number;wide:boolean},ticks:number)=>{if(field.wide)out.setBigUint64(field.offset,BigInt(ticks));else{if(ticks>0xffffffff)fail('the movie duration exceeds its header capacity.');out.setUint32(field.offset,ticks)}}
 write(movie,finalTicks);write(video.duration,finalTicks);write(video.edit,finalTicks)
 write(video.media,Math.round(keep*video.frameSeconds*video.media.scale))
 const replacements=new Map<number,Uint8Array>()
 const makeBox=(box:Box,body:Uint8Array)=>{
  const header=box.body-box.start,result=new Uint8Array(header+body.length),v=new DataView(result.buffer)
  result.set(bytes.subarray(box.start,box.body));if(header===16){v.setUint32(0,1);v.setBigUint64(8,BigInt(result.length))}else v.setUint32(0,result.length)
  result.set(body,header);return result
 }
 const table=(box:Box,entries:number[][],entryBytes:number)=>{
  const body=new Uint8Array(8+entries.length*entryBytes),v=new DataView(body.buffer);body.set(bytes.subarray(box.body,box.body+4));v.setUint32(4,entries.length)
  entries.forEach((entry,i)=>entry.forEach((n,j)=>v.setUint32(8+i*entryBytes+j*4,n)))
  replacements.set(box.start,makeBox(box,body))
 }
 table(video.stts,[[keep,Math.round(video.frameSeconds*video.media.scale)]],8)
 if(compositions.length)table(compositions[0],[[keep,video.mediaTime]],8)
 const sizeBody=new Uint8Array(12+(fixedSize?0:keep*4)),sizeView=new DataView(sizeBody.buffer)
 sizeBody.set(bytes.subarray(stsz.body,stsz.body+8));sizeView.setUint32(8,keep)
 if(!fixedSize)sizes.slice(0,keep).forEach((n,i)=>sizeView.setUint32(12+i*4,n))
 replacements.set(stsz.start,makeBox(stsz,sizeBody))
 table(stsc,retainedMap.map(m=>[m.first,m.samples,m.description]),12)
 const offsetBody=new Uint8Array(8+retainedOffsets.length*offsetWidth),offsetView=new DataView(offsetBody.buffer)
 offsetBody.set(bytes.subarray(offsetsBox.body,offsetsBox.body+4));offsetView.setUint32(4,retainedOffsets.length)
 retainedOffsets.forEach((n,i)=>offsetWidth===8?offsetView.setBigUint64(8+i*8,BigInt(n)):offsetView.setUint32(8+i*4,n))
 replacements.set(offsetsBox.start,makeBox(offsetsBox,offsetBody))
 const syncs=video.tableParts.filter(b=>b.type==='stss')
 if(syncs.length>1)fail('duplicate video sync indexes.')
 if(syncs.length){const sync=syncs[0],n=countOf(sync,4),all=Array.from({length:n},(_,i)=>number(sync.body+8+i*4));if(input[sync.body]!==0||!n||all[0]!==1||all.some((x,i)=>!x||x>sampleCount||(i>0&&x<=all[i-1])))fail('invalid sync-frame indexes.');table(sync,all.filter(n=>n<=keep).map(n=>[n]),4)}
 const rebuild=(box:Box):Uint8Array=>{
  const replacement=replacements.get(box.start);if(replacement)return replacement
  if(!['moov','trak','mdia','minf','stbl'].includes(box.type))return bytes.subarray(box.start,box.end)
  const parts=children(box).map(rebuild),length=parts.reduce((n,b)=>n+b.length,0),body=new Uint8Array(length);let offset=0
  for(const part of parts){body.set(part,offset);offset+=part.length}
  return makeBox(box,body)
 }
 const rebuilt=rebuild(moov),padding=(moov.end-moov.start)-rebuilt.length
 if(padding<0||(padding>0&&padding<8))fail('the compacted video index cannot be padded safely.')
 // Keep the original moov size and mdat byte offsets: only unused metadata space
 // becomes a valid free box. Every original AAC packet and video payload is intact.
 bytes.fill(0,moov.start,moov.end);bytes.set(rebuilt,moov.start)
 if(moov.body-moov.start===16)out.setBigUint64(moov.start+8,BigInt(moov.end-moov.start));else out.setUint32(moov.start,moov.end-moov.start)
 if(padding){const p=moov.start+rebuilt.length;out.setUint32(p,padding);bytes.set([102,114,101,101],p+4)}
 return {bytes,sourceDuration,finalDuration,audioDuration,removedTailSeconds,method:'mp4-presentation-trim'}
}

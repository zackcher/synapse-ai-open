/** Remove audio track indexes without moving or re-encoding any video sample. */
export const MAX_SILENT_FINISH_BYTES=32*1024*1024
export function finishSilentMp4(input:Uint8Array):{bytes:Uint8Array;removedAudioTracks:number}{
 const fail=(reason:string):never=>{throw Error('Silent video finishing: '+reason)}
 if(input.length<32||input.length>MAX_SILENT_FINISH_BYTES)fail('the saved MP4 must fit within 32 MB.')
 const view=new DataView(input.buffer,input.byteOffset,input.byteLength)
 type Box={start:number;body:number;end:number;type:string}
 const text=(p:number)=>String.fromCharCode(...input.subarray(p,p+4))
 function boxes(start:number,end:number):Box[]{
  const out:Box[]=[]
  for(let p=start;p<end;){
   if(p+8>end)fail('truncated MP4 box.')
   let size=view.getUint32(p),header=8
   if(size===1){if(p+16>end)fail('truncated extended box.');const big=view.getBigUint64(p+8);if(big>BigInt(Number.MAX_SAFE_INTEGER))fail('oversized box.');size=Number(big);header=16}
   if(size===0)size=end-p
   if(size<header||p+size>end||out.length>=10000)fail('invalid MP4 structure.')
   out.push({start:p,body:p+header,end:p+size,type:text(p+4)});p+=size
  }
  return out
 }
 const top=boxes(0,input.length),moovs=top.filter(b=>b.type==='moov')
 if(moovs.length!==1||!top.some(b=>b.type==='ftyp')||!top.some(b=>b.type==='mdat')||top.some(b=>['moof','mfra'].includes(b.type)))fail('only a complete progressive MP4 is supported.')
 const parts=boxes(moovs[0].body,moovs[0].end)
 if(parts.some(b=>b.type==='mvex'))fail('fragmented MP4 is unsupported.')
 const remove:Box[]=[],videos:Box[]=[]
 for(const track of parts.filter(b=>b.type==='trak')){
  const children=boxes(track.body,track.end)
  if(children.some(b=>b.type==='tref'))fail('cross-track dependencies require review.')
  const media=children.filter(b=>b.type==='mdia')
  if(media.length!==1)fail('invalid track media.')
  const handlers=boxes(media[0].body,media[0].end).filter(b=>b.type==='hdlr')
  if(handlers.length!==1||handlers[0].body+12>handlers[0].end)fail('invalid track handler.')
  const kind=text(handlers[0].body+8)
  if(kind==='soun')remove.push(track)
  else if(kind==='vide')videos.push(track)
  else fail('unsupported track type.')
 }
 if(videos.length!==1)fail('exactly one video track is required.')
 if(!remove.length)return {bytes:input,removedAudioTracks:0}
 // Keep every box and chunk offset fixed. Players ignore free boxes, so no audio
 // track can be selected; compressed video samples and timing remain byte-identical.
 const result=input.slice()
 for(const box of [...remove,...parts.filter(b=>b.type==='iods')]){
  result.set(new TextEncoder().encode('free'),box.start+4);result.fill(0,box.body,box.end)
 }
 return {bytes:result,removedAudioTracks:remove.length}
}

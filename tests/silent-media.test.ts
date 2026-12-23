import {describe,it,expect,vi} from 'vitest'
import {readFileSync} from 'node:fs'
import {finishSilentMp4,MAX_SILENT_FINISH_BYTES} from '../cloudflare/native/silent-media'
import {mp4Metadata} from '../cloudflare/native/media'
const source=new Uint8Array(readFileSync('tests/fixtures/phase2-final.mp4'))
function boxes(bytes:Uint8Array,start=0,end=bytes.length){const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out:{type:string;start:number;end:number}[]=[];for(let p=start;p<end;){const size=v.getUint32(p);out.push({type:String.fromCharCode(...bytes.subarray(p+4,p+8)),start:p,end:p+size});p+=size}return out}
describe('lossless silent MP4 finishing',()=>{
 it('removes audio selection, preserving compressed media, full video track, dimensions and timing',()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('network forbidden'))
  try{
   const before=mp4Metadata(source),result=finishSilentMp4(source)
   expect(before.hasAudio).toBe(true);expect(result.removedAudioTracks).toBe(1)
   expect(mp4Metadata(result.bytes)).toEqual({...before,hasAudio:false})
   for(const b of boxes(source).filter(b=>b.type==='mdat'))expect(result.bytes.subarray(b.start,b.end)).toEqual(source.subarray(b.start,b.end))
   const moov=boxes(source).find(b=>b.type==='moov')!
   for(const b of boxes(source,moov.start+8,moov.end).filter(b=>b.type==='trak')){
    if(String.fromCharCode(...result.bytes.subarray(b.start+4,b.start+8))==='trak')expect(result.bytes.subarray(b.start,b.end)).toEqual(source.subarray(b.start,b.end))
   }
   expect(source).toEqual(new Uint8Array(readFileSync('tests/fixtures/phase2-final.mp4')))
   expect(result.bytes.length).toBe(source.length)
   expect(finishSilentMp4(result.bytes)).toEqual({bytes:result.bytes,removedAudioTracks:0})
   expect(fetcher).not.toHaveBeenCalled()
  }finally{fetcher.mockRestore()}
 })
 it('keeps reordered video samples intact because it never trims or re-encodes them',()=>{
  const bytes=new Uint8Array(readFileSync('tests/fixtures/avatar-reordered.mp4')),result=finishSilentMp4(bytes)
  expect(mp4Metadata(result.bytes)).toEqual({...mp4Metadata(bytes),hasAudio:false})
 })
 it('rejects oversized, fragmented and truncated files',()=>{
  expect(()=>finishSilentMp4(new Uint8Array(MAX_SILENT_FINISH_BYTES+1))).toThrow('32 MB')
  expect(()=>finishSilentMp4(source.subarray(0,source.length-1))).toThrow('invalid MP4')
  const invalid=source.slice();invalid.set(new TextEncoder().encode('moof'),4)
  expect(()=>finishSilentMp4(invalid)).toThrow('progressive MP4')
 })
})

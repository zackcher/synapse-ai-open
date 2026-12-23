import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { finishAvatarMp4, MAX_AVATAR_FINISH_BYTES } from '../cloudflare/native/avatar-media'
import { mp4Metadata } from '../cloudflare/native/media'

// Offline synthetic 4s H.264 (no reordered frames) + 2.5s AAC fixture. No provider calls.
const original = new Uint8Array(readFileSync('tests/fixtures/avatar-extra-tail.mp4'))
type Box = { type:string; start:number; body:number; end:number; children:Box[] }
function layout(bytes:Uint8Array,start=0,end=bytes.length):Box[]{
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),out:Box[]=[]
 for(let p=start;p<end;){const size=view.getUint32(p),type=String.fromCharCode(...bytes.subarray(p+4,p+8)),body=p+8;out.push({type,start:p,body,end:p+size,children:['moov','trak','mdia','minf','stbl','edts'].includes(type)?layout(bytes,body,p+size):[]});p+=size}
 return out
}
function get(boxes:Box[],type:string):Box{const b=boxes.find(b=>b.type===type);if(!b)throw Error('Missing fixture '+type);return b}
function fixtureParts(bytes:Uint8Array=original){const top=layout(bytes),moov=get(top,'moov'),tracks=moov.children.filter(b=>b.type==='trak');const track=(kind:string)=>tracks.find(t=>{const h=get(get(t.children,'mdia').children,'hdlr');return String.fromCharCode(...bytes.subarray(h.body+8,h.body+12))===kind})!;const video=track('vide'),audio=track('soun');return {top,movie:get(moov.children,'mvhd'),video,audio,videoHeader:get(video.children,'tkhd'),videoEdit:get(get(video.children,'edts').children,'elst'),audioEdit:get(get(audio.children,'edts').children,'elst')}}
const sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex')
function patch(f:(bytes:Uint8Array,view:DataView,parts:ReturnType<typeof fixtureParts>)=>void){const bytes=original.slice();f(bytes,new DataView(bytes.buffer),fixtureParts(bytes));return bytes}

describe('Avatar MP4 presentation finishing',()=>{
 it('ends on the first frame boundary after all audio, with unchanged encoded media and audio track',()=>{
  const fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Tests must remain offline'))
  try{
   const result=finishAvatarMp4(original,2.5),before=fixtureParts(),after=fixtureParts(result.bytes)
   expect(result).toMatchObject({sourceDuration:4,finalDuration:2.5,audioDuration:2.5,removedTailSeconds:1.5,method:'mp4-presentation-trim'})
   expect(mp4Metadata(result.bytes)).toMatchObject({duration:2.5,hasAudio:true,width:160,height:240})
   for(const media of before.top.filter(b=>b.type==='mdat'))expect(sha(result.bytes.subarray(media.start,media.end))).toBe(sha(original.subarray(media.start,media.end)))
   expect(result.bytes.subarray(after.audio.start,after.audio.end)).toEqual(original.subarray(before.audio.start,before.audio.end))
   expect(original).toEqual(new Uint8Array(readFileSync('tests/fixtures/avatar-extra-tail.mp4')))
   expect(result.bytes.length).toBe(original.length)
   expect(fetch).not.toHaveBeenCalled()
  }finally{fetch.mockRestore()}
 })
 it('rejects reordered B-frames instead of risking broken decoder dependencies',()=>{
  const reordered=new Uint8Array(readFileSync('tests/fixtures/avatar-reordered.mp4'))
  expect(()=>finishAvatarMp4(reordered,2.5)).toThrow('reordered video frames')
 })
 it('is idempotent and returns an already-finished file without another copy or timing change',()=>{
  const first=finishAvatarMp4(original,2.5),again=finishAvatarMp4(first.bytes,2.5)
  expect(again.bytes).toBe(first.bytes);expect(again.method).toBe('unchanged');expect(again.removedTailSeconds).toBe(0)
 })
 it('accepts small codec duration differences but rejects a different or truncated recording',()=>{
  expect(finishAvatarMp4(original,2.48).audioDuration).toBe(2.5)
  expect(()=>finishAvatarMp4(original,3)).toThrow('returned audio')
  expect(()=>finishAvatarMp4(original,2)).toThrow('returned audio')
 })
 it('rejects a video shorter than the audio rather than trimming the voice',()=>{
  const bytes=patch((_b,v,p)=>{v.setUint32(p.movie.body+16,2000);v.setUint32(p.videoHeader.body+20,2000);v.setUint32(p.videoEdit.body+8,2000)})
  expect(()=>finishAvatarMp4(bytes,2.5)).toThrow('ends before the recording')
 })
 it('rejects missing audio and unsupported fragmented output',()=>{
  const missing=patch((b,_v,p)=>{const h=get(get(p.audio.children,'mdia').children,'hdlr');b.set(new TextEncoder().encode('text'),h.body+8)})
  expect(()=>finishAvatarMp4(missing,2.5)).toThrow('one audio track')
  const fragmented=patch(b=>{b.set(new TextEncoder().encode('moof'),4)})
  expect(()=>finishAvatarMp4(fragmented,2.5)).toThrow('progressive MP4')
 })
 it('rejects encrypted or unsupported sample descriptions',()=>{
  const encrypted=patch((b,_v,p)=>{const table=get(get(get(p.video.children,'mdia').children,'minf').children,'stbl');const description=get(table.children,'stsd');b.set(new TextEncoder().encode('encv'),description.body+12)})
  expect(()=>finishAvatarMp4(encrypted,2.5)).toThrow('clear H.264')
 })
 it('rejects multiple edits, empty leading edits and playback-rate changes',()=>{
  expect(()=>finishAvatarMp4(patch((_b,v,p)=>v.setUint32(p.videoEdit.body+4,2)),2.5)).toThrow('edit lists')
  expect(()=>finishAvatarMp4(patch((_b,v,p)=>v.setInt32(p.audioEdit.body+12,-1)),2.5)).toThrow('leading offsets')
  expect(()=>finishAvatarMp4(patch((_b,v,p)=>v.setInt16(p.videoEdit.body+16,2)),2.5)).toThrow('natural playback speed')
 })
 it('rejects conflicting sample/track timing and truncated boxes',()=>{
  expect(()=>finishAvatarMp4(patch((_b,v,p)=>v.setUint32(p.videoHeader.body+20,3900)),2.5)).toThrow('durations conflict')
  const wrongSamples=patch((_b,v,p)=>{const mdhd=get(get(p.video.children,'mdia').children,'mdhd');v.setUint32(mdhd.body+16,1)})
  expect(()=>finishAvatarMp4(wrongSamples,2.5)).toThrow('sample timing conflicts')
  expect(()=>finishAvatarMp4(original.subarray(0,original.length-1),2.5)).toThrow('truncated MP4 box')
 })
 it('bounds memory and validates the saved recording before parsing',()=>{
  expect(()=>finishAvatarMp4(new Uint8Array(MAX_AVATAR_FINISH_BYTES+1),2.5)).toThrow('32 MB')
  for(const seconds of [NaN,0,1,301,Infinity])expect(()=>finishAvatarMp4(original,seconds)).toThrow('recording duration is invalid')
 })
})

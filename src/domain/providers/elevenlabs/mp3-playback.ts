import {mp3Duration} from './elevenlabs.utils'
/** Measure the unchanged recording, excluding Xing header and encoder padding when present. */
export function mp3PlaybackDuration(bytes:Uint8Array):number {
 const framesDuration=mp3Duration(bytes)
 let p=0
 if(bytes[0]===73&&bytes[1]===68&&bytes[2]===51)p=10+((bytes[6]&127)<<21)+((bytes[7]&127)<<14)+((bytes[8]&127)<<7)+(bytes[9]&127)+(bytes[5]&16?10:0)
 for(;p+4<bytes.length;p++){
  if(bytes[p]!==255||(bytes[p+1]&224)!==224)continue
  const version=(bytes[p+1]>>3)&3,layer=(bytes[p+1]>>1)&3,rateIndex=(bytes[p+2]>>2)&3
  if(version===1||layer!==1||rateIndex===3)continue
  const rate=[44100,48000,32000][rateIndex]/(version===3?1:version===2?2:4),mono=(bytes[p+3]>>6)===3
  let x=p+4+((bytes[p+1]&1)?0:2)+(version===3?(mono?17:32):(mono?9:17))
  const tag=String.fromCharCode(...bytes.slice(x,x+4));if(tag!=='Xing'&&tag!=='Info')return framesDuration
  const read=(at:number)=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(at)
  if(x+12>bytes.length)return framesDuration
  const flags=read(x+4);x+=8;if(!(flags&1))return framesDuration
  const count=read(x);x+=4;if(flags&2)x+=4;if(flags&4)x+=100;if(flags&8)x+=4
  if(x+24>bytes.length)return framesDuration
  const encoder=String.fromCharCode(...bytes.slice(x,x+4));if(!['LAME','Lavc','Lavf'].includes(encoder))return framesDuration
  const delay=(bytes[x+21]<<4)|(bytes[x+22]>>4),padding=((bytes[x+22]&15)<<8)|bytes[x+23]
  const duration=(count*(version===3?1152:576)-delay-padding)/rate
  return duration>0&&duration<=framesDuration&&framesDuration-duration<0.3?duration:framesDuration
 }
 return framesDuration
}

import type { WordTimestamp } from '../voiceover.provider'

export type CharacterAlignment = { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] }
/** Whitespace-delimited words, preserving punctuation, Arabic and combining characters. */
export function alignmentToWords(a: CharacterAlignment): WordTimestamp[] {
 if (!a || !Array.isArray(a.characters) || !a.characters.length || a.characters.length !== a.character_start_times_seconds?.length || a.characters.length !== a.character_end_times_seconds?.length) throw Error('Voice timestamps are missing or malformed.')
 const words: WordTimestamp[] = []
 let word = '', start = 0, end = 0, previous = 0
 const flush = () => { if (word) words.push({word, start, end}); word = '' }
 a.characters.forEach((c, i) => {
  const s=a.character_start_times_seconds[i], e=a.character_end_times_seconds[i]
  if (typeof c!=='string'||!Number.isFinite(s)||!Number.isFinite(e)||s<0||e<s||s<previous) throw Error('Voice timestamps are not ordered.')
  previous=s
  for (const char of c) {
   if (/\s/u.test(char)) flush()
   else { if (!word) start=s; word+=char; end=e }
  }
 })
 flush()
 if (!words.length) throw Error('Voice timestamps contain no spoken words.')
 return words
}
/** Frame-based MP3 duration; includes encoder padding, rather than assuming the last spoken word is the end. */
export function mp3Duration(bytes: Uint8Array): number {
 let p=0, seconds=0, frames=0
 if (bytes[0]===73&&bytes[1]===68&&bytes[2]===51) p=10+((bytes[6]&127)<<21)+((bytes[7]&127)<<14)+((bytes[8]&127)<<7)+(bytes[9]&127)+(bytes[5]&16?10:0)
 while(p+4<=bytes.length) {
  if(bytes[p]!==255||(bytes[p+1]&224)!==224) { p++; continue }
  const version=(bytes[p+1]>>3)&3, layer=(bytes[p+1]>>1)&3, rateIndex=(bytes[p+2]>>2)&3, bitIndex=bytes[p+2]>>4
  if(version===1||layer!==1||rateIndex===3||bitIndex===0||bitIndex===15) { p++; continue }
  const rate=[44100,48000,32000][rateIndex]/(version===3?1:version===2?2:4)
  const bitrate=(version===3?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[bitIndex]*1000
  const length=Math.floor((version===3?144:72)*bitrate/rate)+((bytes[p+2]>>1)&1)
  if(p+length>bytes.length) break
  seconds+=(version===3?1152:576)/rate; frames++; p+=length
 }
 if(frames<2||seconds<=0||seconds>60) throw Error('The voice response is not a readable MP3 of 60 seconds or less.')
 return seconds
}
/**
 * Applies -6.02 dB to MPEG Layer III audio by lowering each granule's global_gain
 * four steps. This edits MP3 side information on a copy, so the Worker needs no
 * audio codec or local FFmpeg process. The original R2 voice file stays untouched.
 */
export const KLING_LIPSYNC_AUDIO_GAIN = 0.5
export function attenuateMp3Gain(bytes: Uint8Array, scale = KLING_LIPSYNC_AUDIO_GAIN): Uint8Array {
 if (!Number.isFinite(scale) || scale <= 0 || scale > 1) throw Error('Lip-sync audio gain must be greater than zero and no louder than the original.')
 const steps = Math.round(4 * Math.log2(scale))
 if (steps >= 0) return bytes.slice()
 const output = bytes.slice()
 let p = 0, frames = 0
 if (output[0] === 73 && output[1] === 68 && output[2] === 51 && output.length >= 10) {
  const tagSize = ((output[6] & 127) << 21) | ((output[7] & 127) << 14) | ((output[8] & 127) << 7) | (output[9] & 127)
  p = Math.min(output.length, 10 + tagSize + (output[5] & 16 ? 10 : 0))
 }
 const bitratesV1 = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]
 const bitratesV2 = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160]
 const baseRates = [44100,48000,32000]
 while (p + 4 <= output.length) {
  const h1 = output[p + 1], h2 = output[p + 2], h3 = output[p + 3]
  if (output[p] !== 255 || (h1 & 224) !== 224) { p++; continue }
  const version = (h1 >> 3) & 3, layer = (h1 >> 1) & 3, rateIndex = (h2 >> 2) & 3, bitrateIndex = h2 >> 4
  if (version === 1 || layer !== 1 || rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) { p++; continue }
  const sampleRate = baseRates[rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4)
  const bitrate = (version === 3 ? bitratesV1 : bitratesV2)[bitrateIndex] * 1000
  const frameLength = Math.floor((version === 3 ? 144 : 72) * bitrate / sampleRate) + ((h2 >> 1) & 1)
  if (p + frameLength > output.length) { p++; continue }
  const channels = (h3 >> 6) === 3 ? 1 : 2
  const crcPresent = (h1 & 1) === 0
  const sideStart = p + 4 + (crcPresent ? 2 : 0)
  const sideBytes = version === 3 ? (channels === 1 ? 17 : 32) : (channels === 1 ? 9 : 17)
  if (sideStart + sideBytes > p + frameLength) throw Error('The MP3 lip-sync audio has an incomplete frame. No lip-sync request was submitted.')
  let bit = 0
  const sideBits = sideBytes * 8
  const read = (count: number) => {
   if (bit + count > sideBits) throw Error('The MP3 lip-sync audio has malformed frame side information. No lip-sync request was submitted.')
   let value = 0
   for (let i = 0; i < count; i++, bit++) value = (value << 1) | ((output[sideStart + (bit >> 3)] >> (7 - (bit & 7))) & 1)
   return value
  }
  const skip = (count: number) => { read(count) }
  skip(version === 3 ? 9 : 8)
  skip(version === 3 ? (channels === 1 ? 5 : 3) : (channels === 1 ? 1 : 2))
  if (version === 3) skip(channels * 4)
  const gainOffsets: number[] = []
  const granules = version === 3 ? 2 : 1
  for (let gr = 0; gr < granules; gr++) for (let ch = 0; ch < channels; ch++) {
   skip(12 + 9)
   gainOffsets.push(sideStart * 8 + bit)
   skip(8)
   skip(version === 3 ? 4 : 9)
   const switched = read(1)
   if (switched) skip(2 + 1 + 5 + 5 + 9)
   else skip(5 + 5 + 5 + 4 + 3)
   if (version === 3) skip(1)
   skip(1 + 1)
  }
  for (const offset of gainOffsets) {
   let gain = 0
   for (let i = 0; i < 8; i++) gain = (gain << 1) | ((output[(offset + i) >> 3] >> (7 - ((offset + i) & 7))) & 1)
   const adjusted = Math.max(0, gain + steps)
   for (let i = 0; i < 8; i++) {
    const absolute = offset + i, index = absolute >> 3, mask = 1 << (7 - (absolute & 7)), value = (adjusted >> (7 - i)) & 1
    output[index] = value ? output[index] | mask : output[index] & ~mask
   }
  }
  if (crcPresent) {
   let crc = 65535
   const update = (value: number) => { for (let mask = 128; mask; mask >>= 1) { const top = (crc >> 15) & 1; crc = (crc << 1) & 65535; if (top !== ((value & mask) ? 1 : 0)) crc ^= 32773 } }
   update(output[p + 2]); update(output[p + 3])
   for (let i = 0; i < sideBytes; i++) update(output[sideStart + i])
   output[p + 4] = crc >> 8; output[p + 5] = crc & 255
  }
  frames++
  p += frameLength
 }
 if (!frames) throw Error('The saved voice is not a supported MPEG Layer III MP3. No lip-sync request was submitted.')
 return output
}
export function durationMismatch(actual:number,_target:number): string|null {
 // Video length follows measured TTS duration, not the brief’s estimate.
 return !Number.isFinite(actual)||actual<=0||actual>15
  ? 'Voice duration is '+(Number.isFinite(actual)?actual.toFixed(2):'unknown')+'s. Kling supports a maximum 15-second video; shorten the script and explicitly regenerate voice. No automatic retry was made.'
  : null
}

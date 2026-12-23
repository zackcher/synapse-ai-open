import { providerHttpError, providerTransportError } from '../provider-http'
import type { VoiceoverProvider, VoiceoverRequest, VoiceoverResult } from '../voiceover.provider'
import { alignmentToWords, mp3Duration } from './elevenlabs.utils'

export class ElevenLabsProvider implements VoiceoverProvider {
 constructor(private config:{apiKey:string;model:string;defaultVoiceId?:string}, private transport:typeof fetch=(...args)=>globalThis.fetch(...args)) {}
 async generate(request:VoiceoverRequest):Promise<VoiceoverResult> {
  const voice=request.voiceId||this.config.defaultVoiceId
  if(!this.config.apiKey||!voice||!/^[a-zA-Z0-9_-]{1,100}$/.test(voice)) throw Error('Configure the ElevenLabs secret and a valid default voice ID before generating.')
  let response:Response
  try { response=await this.transport('https://api.elevenlabs.io/v1/text-to-speech/'+encodeURIComponent(voice)+'/with-timestamps?output_format=mp3_44100_128',{method:'POST',headers:{'xi-api-key':this.config.apiKey,'Content-Type':'application/json'},body:JSON.stringify({text:request.script,model_id:request.model||this.config.model,language_code:request.language==='ar-MA'?'ar':request.language}),redirect:'manual',signal:AbortSignal.timeout(25000)}) }
  catch(e) { throw providerTransportError(e,'ElevenLabs',[this.config.apiKey]) }
  if(!response.ok) throw await providerHttpError(response,'ElevenLabs',[this.config.apiKey])
  let data:any;try{data=await response.json()}catch{throw Error('ElevenLabs returned invalid JSON. Check provider history; no automatic retry was made.')}
  if(typeof data.audio_base64!=='string'||data.audio_base64.length>8*1024*1024) throw Error('ElevenLabs returned missing or oversized audio. Check provider history; no retry was made.')
  let bytes:Uint8Array
  try { bytes=Uint8Array.from(atob(data.audio_base64),c=>c.charCodeAt(0)) } catch { throw Error('ElevenLabs returned invalid audio encoding. No retry was made.') }
  const wordTimestamps=alignmentToWords(data.normalized_alignment||data.alignment),durationSeconds=mp3Duration(bytes)
  if(wordTimestamps.at(-1)!.end>durationSeconds+0.15) throw Error('Voice timestamps extend beyond the MP3. No retry was made.')
  return {audioUrl:'',audioBytes:bytes,durationSeconds,wordTimestamps}
 }
}

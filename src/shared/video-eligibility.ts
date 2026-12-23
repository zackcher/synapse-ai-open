import { isKlingNativeLanguage, KLING_NATIVE_LANGUAGE_ERROR, KLING_NATIVE_MAX_SECONDS } from './kling-model'
import type { ProjectLanguage } from '../domain/project/project.types'
import type { Phase1Generation } from './phase1'
import { isElevenLabsVoice, type VideoRoute, type VoiceGeneration } from './phase2'

export type VideoEligibilityInput = {
 projectId:string; duration?:number; language:ProjectLanguage; mock:boolean
 klingConfigured:boolean; image:Phase1Generation|null; voices:VoiceGeneration[]
 route?:VideoRoute; avatarEnabled?:boolean; allowSimulation?:boolean
}
export type VideoEligibility = {ready:boolean;reason:string|null;voiceId:string|null;duration:number;voiceDuration?:number;minimumDuration?:number}
export const KLING_MIN_VIDEO_SECONDS=3
export const KLING_MAX_VIDEO_SECONDS=15
/** Kling accepts whole seconds. Round up so narration is not cut short. */
export function videoDurationForVoice(seconds:number,maximum=KLING_MAX_VIDEO_SECONDS):number|null {
 if(!Number.isFinite(seconds)||seconds<=0)return null
 const duration=Math.max(KLING_MIN_VIDEO_SECONDS,Math.ceil(seconds-1e-6))
 return duration<=maximum?duration:null
}
export function videoEligibility(input:VideoEligibilityInput):VideoEligibility {
 const blocked=(reason:string,voice?:VoiceGeneration,duration=input.duration??0,minimumDuration?:number):VideoEligibility=>({ready:false,reason,voiceId:voice?.id||null,duration,...(voice?.durationSeconds!==undefined?{voiceDuration:voice.durationSeconds}:{}),...(minimumDuration!==undefined?{minimumDuration}:{})})
 if(!input.projectId)return blocked('Choose a saved project before creating a video.')
 if(input.mock&&!input.allowSimulation)return blocked('Live video is disabled because USE_MOCK_ETAPE_2=true. Enable live mode before the controlled test.')
 if(!input.mock&&!input.klingConfigured)return blocked('Kling is not configured. Add KLING_API_KEY to the production Worker.')
 const image=input.image
 if(!image||image.projectId!==input.projectId||image.type!=='image'||image.status!=='ready'||!image.assetId)return blocked('Choose a completed generated image from this project.')
 if(input.route==='avatar'&&!input.avatarEnabled)return blocked('Kling Avatar is disabled for this workspace. No fallback or generation was submitted.')
 if(input.route==='kling_native'){
  if(!isKlingNativeLanguage(input.language))return blocked(KLING_NATIVE_LANGUAGE_ERROR)
  const duration=input.duration??5
  if(!Number.isInteger(duration)||duration<KLING_MIN_VIDEO_SECONDS||duration>KLING_NATIVE_MAX_SECONDS){
   return blocked('Choose a whole-second Kling 4.0 speech video length from 3 to 30 seconds.')
  }
  return {ready:true,reason:null,voiceId:null,duration}
 }
 if(input.route==='broll'){const duration=input.duration??5;return Number.isInteger(duration)&&duration>=3&&duration<=15?{ready:true,reason:null,voiceId:null,duration}:blocked('Choose a whole-second B-roll length from 3 to 15 seconds.')}
 const maximum=input.route==='kling_lipsync'?KLING_NATIVE_MAX_SECONDS:KLING_MAX_VIDEO_SECONDS
 const voices=input.voices.filter(v=>v.projectId===input.projectId&&v.mock===input.mock&&((input.route!=='avatar'&&input.route!=='kling_lipsync')||isElevenLabsVoice(v))).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))
 if(!voices.length)return blocked(input.route==='avatar'
  ?'Choose a saved ElevenLabs recording from this project in the selected language.'
  :'No '+(input.mock?'simulated':'real')+' voice is saved for this project. Generate a voice first.')
 const voiceIssue=(voice:VoiceGeneration):string|null=>{
  if(voice.status==='failed')return 'Voice generation failed'+(voice.error?': '+voice.error:'. Generate a successful voice before video.')
  if(voice.status!=='completed')return 'Voice is still '+voice.status+'. Wait for Voice ready before creating video.'
  if(!voice.mock&&!voice.audioKey)return 'The voice has no saved MP3 in R2. Refresh its result before creating video.'
  if(voice.language!==input.language)return 'The saved voice language does not match this project. Choose a voice in '+input.language+'.'
  const actual=voice.durationSeconds
  if(actual===undefined||!Number.isFinite(actual)||actual<=0)return 'The voice has no valid measured duration. Refresh its metadata before creating video.'
  if(input.route==='kling_lipsync'&&actual<2)return 'Kling Lip Sync requires at least two seconds of recorded audio.'
  if(input.route==='avatar')return actual<2||actual>300?'Avatar requires a saved recording between 2 and 300 seconds.':null
  if(actual>maximum)return 'This voice is '+actual.toFixed(2)+'s. Kling supports videos up to '+maximum+' seconds; shorten the script and explicitly regenerate voice.'
  if(!videoDurationForVoice(actual,maximum))return 'The voice duration is outside Kling’s supported '+KLING_MIN_VIDEO_SECONDS+'–'+maximum+' second range.'
  return null
 }
 const selected=voices.find(v=>voiceIssue(v)===null)
 if(!selected){
  const voice=voices[0],minimum=videoDurationForVoice(voice.durationSeconds||0,maximum)??undefined
  return blocked(voiceIssue(voice)!,voice,input.duration??minimum??0,minimum)
 }
 if(input.route==='avatar'){const duration=selected.durationSeconds!;if(input.duration!==undefined&&Math.abs(input.duration-duration)>0.05)return blocked('Avatar uses the exact recorded audio length ('+duration.toFixed(3)+'s). Remove the manual duration; audio will not be trimmed or stretched.',selected,duration);if(selected.wordTimestamps.some(w=>!Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||w.end<w.start||w.end>duration+0.1))return blocked('Voice timestamps conflict with the measured recording. Check the saved audio before submitting.',selected,duration);return {ready:true,reason:null,voiceId:selected.id,duration,voiceDuration:duration}}
 const minimumDuration=videoDurationForVoice(selected.durationSeconds!,maximum)!
 const duration=input.duration??minimumDuration
 if(!Number.isInteger(duration)||duration<KLING_MIN_VIDEO_SECONDS||duration>maximum)return blocked('Choose a whole-second video length from '+KLING_MIN_VIDEO_SECONDS+' to '+maximum+' seconds.',selected,duration,minimumDuration)
 if(duration<minimumDuration)return blocked('This voice is '+selected.durationSeconds!.toFixed(2)+'s. Choose at least '+minimumDuration+' seconds so the entire voice fits in the video.',selected,duration,minimumDuration)
 const last=selected.wordTimestamps.at(-1)
 if(last&&(!Number.isFinite(last.end)||last.end>duration+0.001))return blocked('Spoken audio extends past the '+duration+'s video. Choose a longer video length.',selected,duration,minimumDuration)
 return {ready:true,reason:null,voiceId:selected.id,duration,voiceDuration:selected.durationSeconds,minimumDuration}
}
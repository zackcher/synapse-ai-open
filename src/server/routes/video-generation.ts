import { klingVideoMethod, KLING_NATIVE_ENDPOINT, KLING_NATIVE_MODEL, KLING_NATIVE_SCRIPT_LIMIT } from '../../shared/kling-model'
import { z } from 'zod'
import { startVideo, finishSavedVideo, PipelineError } from '../../../cloudflare/native/phase2'
import type { CloudStore } from '../../../cloudflare/native/store'
export const VideoInput=z.object({projectId:z.string().uuid(),imageGenerationId:z.string().uuid(),voiceoverGenerationId:z.string().uuid().optional(),route:z.enum(['kling_native','legacy_lipsync','avatar','kling_lipsync','broll']).optional(),motionModel:z.enum(['kling-4.0','kling-4.0-flash']).optional(),approvedScript:z.string().max(KLING_NATIVE_SCRIPT_LIMIT).refine(value=>value.trim().length>0,'Enter a spoken script.').optional(),scriptApproved:z.literal(true).optional(),avatarAttemptApproved:z.literal(true).optional(),lipSyncApproved:z.literal(true).optional(),unverifiedLipSyncEstimate:z.number().positive().max(100).optional(),expectedEndpoint:z.enum([KLING_NATIVE_ENDPOINT,'/image-to-video/kling-4.0','/image-to-video/kling-4.0-flash','/v1/videos/avatar/image2video','/v1/videos/image2video']).optional(),duration:z.number().min(2).max(300).optional(),motionPrompt:z.string().trim().min(1).max(800).optional(),negativePrompt:z.string().trim().min(1).max(1200).optional(),requestId:z.string().uuid().optional()}).strict()
export function handleVideoGenerationRoute(body:unknown,store:CloudStore){
 const input=VideoInput.parse(body)
 if(input.route==='broll')throw new PipelineError('UGC Video requires a speech method. Refresh the studio and review your spoken script.',409)
 if(!input.route||!input.expectedEndpoint||input.expectedEndpoint!==klingVideoMethod(input.route,input.motionModel).endpoint)throw new PipelineError('Refresh Synapse and review the Video method. The displayed model must match the selected provider route; no task was submitted.',409)
 if(input.route==='kling_native'&&(input.motionModel!==KLING_NATIVE_MODEL||!input.approvedScript||input.scriptApproved!==true||input.voiceoverGenerationId||input.negativePrompt)){
  throw new PipelineError('Review and approve the script for Kling 4.0 native speech. This method uses the script and presenter image.',400)
 }
 if(input.route!=='kling_lipsync'&&input.route!=='kling_native')throw new PipelineError('Choose Kling 4.0 Native Audio or Kling 4.0 + Kling Lip Sync. This older video method is retired.',409)
 if(input.route==='kling_lipsync'&&(!input.lipSyncApproved||!input.voiceoverGenerationId||input.motionModel!==KLING_NATIVE_MODEL||input.approvedScript||input.scriptApproved||input.duration||input.negativePrompt)){
  throw new PipelineError('Choose a saved ElevenLabs recording and approve using Kling Lip Sync.',400)
 }
 if(input.unverifiedLipSyncEstimate!==undefined&&(input.route!=='kling_lipsync'||!input.requestId))throw new PipelineError('A one-time Lip Sync attempt requires the recording method and a request ID.',400)
 if(input.lipSyncApproved&&input.route!=='kling_lipsync')throw new PipelineError('Recording approval applies to Kling Lip Sync only.',400)
 if(input.avatarAttemptApproved)throw new PipelineError('This approval applies to Kling Avatar only.',400)
 const {expectedEndpoint,scriptApproved,lipSyncApproved,...generation}=input
 return startVideo(store,{...generation,route:input.route})
}

export const VideoFinishInput=z.object({jobId:z.string().uuid()}).strict()
export function handleVideoFinishRoute(body:unknown,store:CloudStore){return finishSavedVideo(store,VideoFinishInput.parse(body).jobId)}

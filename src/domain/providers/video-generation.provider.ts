import type { KlingSpeech, KlingV4Model } from '../../shared/kling-model'
import type { ProjectFormat } from '../project/project.types'
import type { KlingMotionPlan } from './kling/kling-motion-prompt.provider'

export type VideoGenerationRequest = {
 firstFrameUrl: string
 lipSyncFootage?: boolean
 motionModel?: KlingV4Model
 speech?: KlingSpeech
 requestId?: string
 motionPrompt: string
 motionPlan?: KlingMotionPlan
 audioUrl?: string
 durationSeconds: number
 aspectRatio: ProjectFormat
}
export type ProviderBilling = {v4?:{model:KlingV4Model;outputDuration?:string;charges:{type:'unit'|'cash';amount:string;currency?:'USD'|'CNY'}[]};final_unit_deduction?:string;flash?:{outputDuration?:string;charges:{type:'unit'|'cash';amount:string;currency?:'USD'|'CNY'}[]};final_balance_deduction?:{quota?:string;list_price?:string}}
export type VideoGenerationResult = {
 providerBilling?:ProviderBilling
 taskId: string
 status: 'queued' | 'processing' | 'completed' | 'failed'
 videoUrl?: string
 videoId?: string
 error?: string
}
export interface VideoGenerationProvider {
 generate(request: VideoGenerationRequest): Promise<VideoGenerationResult>
 getStatus(taskId: string, motionModel?: VideoGenerationRequest['motionModel']): Promise<VideoGenerationResult>
}

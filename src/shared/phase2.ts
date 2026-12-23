import { isKlingV4Model, type KlingV4Model, type KlingSpeech, type SpeechMethods, type SpeechVideoRoute } from './kling-model'
import type { ProviderBilling } from '../domain/providers/video-generation.provider'
import type { WordTimestamp } from '../domain/providers/voiceover.provider'
import type { ProjectLanguage } from '../domain/project/project.types'
import type { KlingMotionPlan } from '../domain/providers/kling/kling-motion-prompt.provider'
export type VideoRoute=SpeechVideoRoute|'broll'
export const AVATAR_PERFORMANCE_PROMPT='A natural creator holding the product steadily at a fixed angle with its label visible. Start with a relaxed resting mouth. Follow the supplied recording exactly, including pauses; relax the mouth when speech stops. Restrained head and shoulder movement, natural blinks, a stable eye-level smartphone camera, consistent identity, lighting, hands and product geometry.'
export type PipelineState='queued'|'generating_motion'|'motion_ready'|'lip_syncing'|'saving_video'|'completed'|'failed'
export const DEFAULT_MOTION_DIRECTION_PROMPT='A natural vertical smartphone video of a creator speaking calmly to camera with soft, subtle, understated mouth movements while holding a product with its label clearly facing forward. Eye-level framing, very subtle organic handheld breathing drift. Relaxed engaging expression, natural blinks, sharp focus maintained on subject and product. Stable indoor background, clean even lighting, cinematic, photorealistic, 4K.'
export const DEFAULT_MOTION_NEGATIVE_PROMPT='wide open mouth, exaggerated jaw drop, screaming mouth, oversized teeth, glowing white teeth, showing lower teeth, over-articulated lips, face warping, hand mutation, finger deformation, morphing, head tilting, excessive movement, sudden zoom, background flicker, blur, low quality, artifacts'
export const LEGACY_DEFAULT_MOTION_DIRECTION_PROMPT='A natural vertical smartphone video of a creator speaking directly to camera while holding a product with its label clearly facing forward. Eye-level framing, very subtle organic handheld breathing drift. Relaxed engaging expression, natural blinks, sharp focus maintained on subject and product. Stable indoor background, clean even lighting, cinematic, photorealistic, 4K.'
export const LEGACY_DEFAULT_MOTION_NEGATIVE_PROMPT='face warping, hand mutation, finger deformation, morphing, head tilting, excessive movement, lip movement, talking mouth, sudden zoom, background flicker, blur, low quality, artifacts'
export const KLING_MOTION_CFG_SCALE=0.45 as const
export const KLING_MOTION_MODE='pro' as const
export const VIDEO_OUTPUT_VALIDATION_ERROR='The saved video does not match the requested duration, 720p resolution or audio state. No paid retry was made.'
export function isKlingAudioDurationError(error:string|null|undefined):boolean {
 return !!error&&/sound_end_time\s+must\s+not\s+exceed\s+the\s+total\s+audio\s+duration/i.test(error)
}
export type AvatarVideoFinishing={sourceDuration:number;finalDuration:number;audioDuration:number;removedTailSeconds:number;method:string}
/** Only the saved provider artifact may be finished; this never authorizes another generation. */
export function isRecoverableAvatarFinish(job:VideoJob):boolean {
 return job.route==='avatar'&&!job.mock&&job.status==='failed'&&!!job.avatarTaskId&&!!job.avatarAttemptedAt&&
  (!!job.providerSourceKey||!!job.providerSourceAttemptedAt||/^Kling returned [\d.]+s; the requested video is [\d.]+s/.test(job.error||''))
}
export function isRecoverableSilentFinish(job:VideoJob):boolean {
 return job.route==='broll'&&isKlingV4Model(job.motionModel)&&!job.mock&&job.status==='failed'&&!!job.motionTaskId&&!!job.motionAttemptedAt&&
  (!!job.providerSourceKey||!!job.providerSourceAttemptedAt||job.error==='Kling added native audio to the silent motion MP4.')
}
export const isRecoverableVideoFinish=(job:VideoJob)=>isRecoverableAvatarFinish(job)||isRecoverableSilentFinish(job)
export type BaseGeneration={id:string;owner:string;projectId:string;requestId:string;fingerprint:string;revision:number;leaseUntil:number;createdAt:string;updatedAt:string;mock:boolean;error:string|null}
export type VoiceProviderName='elevenlabs'|'openai'
export type VoiceGeneration=BaseGeneration & {provider?:VoiceProviderName;status:'queued'|'generating'|'completed'|'failed';script:string;language:ProjectLanguage;voiceId?:string;targetDuration:number;durationSeconds?:number;wordTimestamps:WordTimestamp[];audioKey?:string;audioUrl?:string;attemptedAt?:string;model:string}
// Records created before the provider selector were generated with ElevenLabs.
export const isElevenLabsVoice=(voice:VoiceGeneration)=>voice.provider===undefined||voice.provider==='elevenlabs'
export type VideoJob=BaseGeneration & {sourceMotionJobId?:string;motionModel?:KlingV4Model;configuredMotionModel?:string;providerEndpoint?:string;speech?:KlingSpeech;status:PipelineState;route?:VideoRoute;avatarTaskId?:string;avatarAttemptedAt?:string;sourceAudioKey?:string;sourceAudioSha256?:string;sourceImageSha256?:string;measuredAudioDuration?:number;artifactProviderTaskId?:string;providerBilling?:ProviderBilling;providerSourceKey?:string;providerSourceAttemptedAt?:string;providerSourceTaskId?:string;videoFinishing?:AvatarVideoFinishing;silentAudioRemoved?:boolean;imageGenerationId:string;voiceoverGenerationId:string;imageAssetId:string;motionPrompt:string;negativePrompt?:string;motionPromptInput?:string;motionPromptAttemptedAt?:string;motionPromptPlan?:KlingMotionPlan;duration:number;ratio:'9:16'|'4:5'|'1:1'|'16:9';resolution:'720p'|'provider_default';faceAttemptedAt?:string;faceSessionId?:string;faceId?:string;motionAttemptedAt?:string;lipAttemptedAt?:string;motionTaskId?:string;motionVideoId?:string;lipTaskId?:string;motionKey?:string;finalKey?:string;finalUrl?:string;nextPoll:number}
export type Phase2State={speechMethods:Pick<SpeechMethods,'kling_native'|'kling_lipsync'>;brollModel?:KlingV4Model|null;brollModelError?:string|null;openAiVoiceConfigured?:boolean;avatarEnabled?:boolean;projectDuration:number;projectLanguage:ProjectLanguage;mock:boolean;voiceConfigured:boolean;voiceProviderConfigured:boolean;defaultVoiceConfigured:boolean;videoConfigured:boolean;motionPromptConfigured:boolean;voices:VoiceGeneration[];videos:VideoJob[]}

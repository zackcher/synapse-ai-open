import type { D1Database, R2Bucket, Fetcher } from '@cloudflare/workers-types'
export interface Env {
 ELEVENLABS_API_KEY?:string; ELEVENLABS_MODEL?:string; ELEVENLABS_DEFAULT_VOICE_ID?:string
 SYNAPSE_KLING_LEGACY_ENABLED?:string; SYNAPSE_KLING_LEGACY_CONFIRMED_AT?:string; SYNAPSE_KLING_NATIVE_CONFIRMED_AT?:string
 SYNAPSE_KLING_AVATAR_ENABLED?:string; KLING_API_KEY?:string; KLING_BASE_URL?:string; KLING_VIDEO_RESOLUTION?:string
 DB:D1Database; MEDIA:R2Bucket; ASSETS:Fetcher
 OPENAI_TTS_MODEL?:string; OPENAI_TTS_VOICE?:string
 USE_MOCK_ETAPE_2?:string; OPENAI_API_KEY?:string; THINKER_MODEL?:string; IMAGE_MODEL?:string; SYNAPSE_PHASE1_ENABLED?:string; SYNAPSE_ACTIVE_PHASE?:string
 SYNAPSE_PUBLIC_ORIGIN?:string; SYNAPSE_AUTH_MODE?:'access'|'sites'; ACCESS_TEAM_DOMAIN?:string; ACCESS_AUD?:string
 SYNAPSE_ENABLE_GENERATION?:string; SYNAPSE_TEXT_KEY?:string; SYNAPSE_IMAGE_KEY?:string
 SYNAPSE_TEXT_BASE_URL?:string; SYNAPSE_IMAGE_BASE_URL?:string; SYNAPSE_SCRIPT_MODEL?:string; SYNAPSE_IMAGE_MODELS?:string; SYNAPSE_IMAGE_RESPONSE_MODEL?:string
 SYNAPSE_KLING_ACCESS_KEY?:string; SYNAPSE_KLING_SECRET_KEY?:string; SYNAPSE_KLING_BASE_URL?:string
 SYNAPSE_KLING_MODEL?:string; SYNAPSE_KLING_RESULT_HOSTS?:string
 SYNAPSE_SHOTSTACK_KEY?:string; SYNAPSE_SHOTSTACK_BASE_URL?:string; SYNAPSE_RENDER_RESULT_HOSTS?:string; SYNAPSE_MEDIA_SIGNING_KEY?:string
}
export type JobKind='image'|'script'|'video'
export type JobState='submitting'|'queued'|'running'|'ready'|'failed'|'needs_review'
export type CloudJob={id:string;owner:string;requestId:string;kind:JobKind;projectId:string;state:JobState;providerId:string|null;params:any;result:any;error:string|null;nextPoll:number;leaseUntil:number;createdAt:string;updatedAt:string}
export const now=()=>new Date().toISOString()
export const uuid=()=>crypto.randomUUID()
export const MAX_IMAGE_BYTES=5*1024*1024

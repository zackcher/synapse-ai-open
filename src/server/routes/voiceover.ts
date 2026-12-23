import { z } from 'zod'
import { startVoice } from '../../../cloudflare/native/phase2'
import type { CloudStore } from '../../../cloudflare/native/store'
export const VoiceoverInput=z.object({projectId:z.string().uuid(),script:z.string().trim().min(1).max(1000),language:z.enum(['en','fr','ar','ar-MA']),provider:z.enum(['elevenlabs','openai']).optional(),voiceId:z.preprocess(v=>typeof v==='string'?v.trim()||undefined:v,z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional()),requestId:z.string().uuid().optional()}).strict()
export function handleVoiceoverRoute(body:unknown,store:CloudStore){return startVoice(store,VoiceoverInput.parse(body))}

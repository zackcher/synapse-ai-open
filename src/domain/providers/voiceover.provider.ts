import type { ProjectLanguage } from '../project/project.types'

export type WordTimestamp = {
 word: string
 start: number
 end: number
}
export type VoiceoverRequest = {
 script: string
 voiceId?: string
 model?: string
 provider?: 'elevenlabs' | 'openai'
 language: ProjectLanguage
}
export type VoiceoverResult = {
 audioUrl: string
 audioBytes?: Uint8Array
 durationSeconds: number
 wordTimestamps: WordTimestamp[]
}
export interface VoiceoverProvider {
 generate(request: VoiceoverRequest): Promise<VoiceoverResult>
}

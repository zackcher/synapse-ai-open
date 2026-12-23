import { providerHttpError, providerTransportError } from '../provider-http'
import { mp3Duration } from '../elevenlabs/elevenlabs.utils'
import type { VoiceoverProvider, VoiceoverRequest, VoiceoverResult } from '../voiceover.provider'

export class OpenAISpeechProvider implements VoiceoverProvider {
 constructor(private config: { apiKey: string; model: string; voice: string }, private transport: typeof fetch = (...args) => globalThis.fetch(...args)) {}

 async generate(request: VoiceoverRequest): Promise<VoiceoverResult> {
  const { apiKey, model, voice } = this.config
  if (!apiKey) throw Error('Configure a valid OPENAI_API_KEY in the Worker to generate OpenAI voice.')
  let response: Response
  try {
   response = await this.transport('https://api.openai.com/v1/audio/speech', {
    method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: request.model || model, voice: request.voiceId || voice, input: request.script, response_format: 'mp3' }),
    redirect: 'manual', signal: AbortSignal.timeout(25_000),
   })
  } catch (error) { throw providerTransportError(error, 'OpenAI voice', [apiKey]) }
  if (!response.ok) throw await providerHttpError(response, 'OpenAI voice', [apiKey])
  const contentType = response.headers.get('content-type')?.split(';')[0]
  if (!['audio/mpeg', 'audio/mp3', 'application/octet-stream'].includes(contentType || '')) throw Error('OpenAI voice returned an unexpected audio format.')
  const limit = 5 * 1024 * 1024
  const reader = response.body?.getReader()
  if (!reader) throw Error('OpenAI voice returned an empty audio response.')
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
   const { done, value } = await reader.read()
   if (done) break
   size += value.length
   if (size > limit) { await reader.cancel(); throw Error('OpenAI voice exceeded the 5 MB audio limit.') }
   chunks.push(value)
  }
  const audioBytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { audioBytes.set(chunk, offset); offset += chunk.length }
  return { audioUrl: '', audioBytes, durationSeconds: mp3Duration(audioBytes), wordTimestamps: [] }
 }
}

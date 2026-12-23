import { describe, expect, it, vi } from 'vitest'
import { buildThinkerRequest, createThinkerService, parseThinkerResponse, ThinkerInvalidOutputError, type ThinkerResponsesRequest } from '../thinker.service'
import type { ProjectInput } from '../../project/project.types'
import type { ThinkerOutput } from '../thinker.types'
import { DEFAULT_THINKER_MODEL, DEFAULT_IMAGE_MODEL, parseServerEnv, requireOpenAIKey } from '../../../config/env.schema'
import { MockVoiceoverProvider } from '../../providers/mock/mock-voiceover.provider'
import { MockVideoGenerationProvider } from '../../providers/mock/mock-video-generation.provider'

const input: ProjectInput = {
 product: 'Facial serum', goal: 'Introduce the serum naturally',
 format: '9:16', duration: 10, language: 'en',
}
function fixture(): ThinkerOutput {
 return {
  version: '1.0',
  creative_direction: {
   concept: 'A believable daily routine', hook: 'Meet the serum on my bathroom shelf',
   visual_style: 'Moroccan Natural UGC photography', presenter_direction: 'Everyday woman, relaxed expression with slightly parted lips and subtle natural teeth',
   environment_direction: 'Contemporary lived-in home', camera_direction: 'Eye-level medium close-up',
   lighting_direction: 'Soft household daylight',
  },
  visual_track: {
   image_prompt: 'A realistic everyday Moroccan woman in contemporary everyday clothing presents the serum naturally at eye level, with slightly parted lips showing a subtle hint of softly shaded natural teeth. Frame a medium close-up in a contemporary lived-in home with natural daylight and visible skin texture, preserving the product geometry in a vertical 9:16 composition.',
   kling_motion_prompt: 'Natural blinking and breathing, restrained upper-body movement; preserve face, product geometry and hand anatomy. No warping or sudden zooms.',
  },
  audio_track: {
   video_script: Array.from({ length: 22 }, (_, index) => 'word' + index).join(' '),
   estimated_word_count: 22, target_duration_seconds: 10, language: 'en',
  },
  generation_constraints: {
   aspect_ratio: '9:16', natural_slightly_parted_lips_start_frame: true,
   preserve_product_identity: true, avoid_luxury_staging: true,
  },
 }
}
const response = (output: unknown) => ({
 id: 'mock-response', status: 'completed',
 output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }],
})
const makeService = (create: (request: ThinkerResponsesRequest) => Promise<unknown>) =>
 createThinkerService({ openai: { responses: { create } }, model: 'configured-thinker' })

describe('Thinker Responses service', () => {
 it('requests strict JSON and returns validated output without image/video calls', async () => {
  const create = vi.fn().mockResolvedValue(response(fixture()))
  const result = await makeService(create).generate(input)
  expect(result).toEqual(fixture())
  expect(create).toHaveBeenCalledTimes(1)
  const request = create.mock.calls[0][0]
  expect(request.model).toBe('configured-thinker')
  expect(request.text.format.strict).toBe(true)
  expect(request.text.format.schema.additionalProperties).toBe(false)
  expect(request.text.format.schema).not.toHaveProperty('$schema')
  expect(request.instructions).toContain('Synapse Creative Director')
  expect(request.instructions).toContain('22')
  expect(request).not.toHaveProperty('tools')
  expect(request).not.toHaveProperty('api_key')
 })

 it('validates project input before calling the provider', async () => {
  const create = vi.fn()
  await expect(makeService(create).generate({ ...input, duration: 12 } as unknown as ProjectInput)).rejects.toThrow()
  expect(create).not.toHaveBeenCalled()
 })

 it('uses one schema repair and never silently accepts malformed output', async () => {
  const create = vi.fn().mockResolvedValueOnce(response({ version: 'wrong' })).mockResolvedValueOnce(response(fixture()))
  await expect(makeService(create).generate(input)).resolves.toEqual(fixture())
  expect(create).toHaveBeenCalledTimes(2)
  const repair = JSON.parse(create.mock.calls[1][0].input[0].content[0].text)
  expect(repair.correction.validation_issue).toContain('version')
  expect(repair.correction.previous_output).toContain('wrong')
 })

 it('allows only one combined schema/timing repair even when the repair fails differently', async () => {
  const tooLong = fixture()
  tooLong.audio_track.video_script = Array(100).fill('long').join(' ')
  const create = vi.fn().mockResolvedValueOnce(response({})).mockResolvedValueOnce(response(tooLong))
  await expect(makeService(create).generate(input)).rejects.toBeInstanceOf(ThinkerInvalidOutputError)
  expect(create).toHaveBeenCalledTimes(2)
 })

 it('repairs an out-of-range script using the real word count', async () => {
  const tooLong = fixture()
  tooLong.audio_track.video_script = Array(100).fill('long').join(' ')
  tooLong.audio_track.estimated_word_count = 22
  const create = vi.fn().mockResolvedValueOnce(response(tooLong)).mockResolvedValueOnce(response(fixture()))
  await expect(makeService(create).generate(input)).resolves.toEqual(fixture())
  const repair = JSON.parse(create.mock.calls[1][0].input[0].content[0].text)
  expect(repair.correction.validation_issue).toContain('100 words')
  expect(repair.correction.validation_issue).toContain('19–25')
 })

 it.each(['queued', 'in_progress', 'incomplete', 'failed'])('rejects %s provider results without a repair submission', async status => {
  const create = vi.fn().mockResolvedValue({ ...response(fixture()), status })
  await expect(makeService(create).generate(input)).rejects.toThrow('not completed')
  expect(create).toHaveBeenCalledTimes(1)
 })

 it('does not repair a provider refusal', async () => {
  const create = vi.fn().mockResolvedValue({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Declined' }] }] })
  await expect(makeService(create).generate(input)).rejects.toThrow('declined')
  expect(create).toHaveBeenCalledTimes(1)
 })

 it('does not retry API or transport failures', async () => {
  const create = vi.fn().mockRejectedValue(new Error('provider unavailable'))
  await expect(makeService(create).generate(input)).rejects.toThrow('provider unavailable')
  expect(create).toHaveBeenCalledTimes(1)
 })

 it('rejects output whose language, duration or aspect ratio differs from the input', () => {
  const wrong = fixture()
  wrong.audio_track.language = 'fr'
  expect(() => parseThinkerResponse(response(wrong), input)).toThrow('must match')
  wrong.audio_track.language = 'en'
  wrong.generation_constraints.aspect_ratio = '1:1'
  expect(() => parseThinkerResponse(response(wrong), input)).toThrow('must match')
 })

 it('keeps strict JSON parsing and normalizes the declared count only after validating timing', () => {
  const output = fixture()
  output.audio_track.estimated_word_count = 100
  expect(parseThinkerResponse(response(output), input).audio_track.estimated_word_count).toBe(22)
  expect(() => parseThinkerResponse({ output_text: '~~~' + JSON.stringify(fixture()) }, input)).toThrow('one valid JSON object')
 })

 it('passes image URLs as image inputs and supports server-resolved private references', () => {
  const withReferences = { ...input, productImageUrl: 'https://example.com/serum.png', referenceImageUrls: ['https://example.com/reference.png'] }
  const request = buildThinkerRequest(withReferences, 'configured-thinker')
  expect(request.input[0].content.filter(item => item.type === 'input_image')).toEqual([
   { type: 'input_image', image_url: withReferences.productImageUrl },
   { type: 'input_image', image_url: withReferences.referenceImageUrls[0] },
  ])
  const privateRequest = buildThinkerRequest(withReferences, 'configured-thinker', {
   refs: [{ type: 'input_image', image_url: 'data:image/png;base64,placeholder' }],
  })
  expect(privateRequest.input[0].content.filter(item => item.type === 'input_image')).toHaveLength(1)
  const output = fixture()
  output.generation_constraints.preserve_product_identity = false
  expect(() => parseThinkerResponse(response(output), withReferences)).toThrow('Product identity')
 })
})

describe('Server environment', () => {
 it('defaults to safe future-provider mocks with centralized models', () => {
  const env = parseServerEnv({})
  expect(env).toEqual({ OPENAI_TTS_MODEL:'gpt-4o-mini-tts', OPENAI_TTS_VOICE:'marin', THINKER_MODEL: DEFAULT_THINKER_MODEL, IMAGE_MODEL: DEFAULT_IMAGE_MODEL, USE_MOCK_ETAPE_2: true, SYNAPSE_KLING_AVATAR_ENABLED: false, SYNAPSE_KLING_LEGACY_ENABLED: false, ELEVENLABS_MODEL:'eleven_v4', KLING_BASE_URL:'https://api-singapore.klingai.com', KLING_VIDEO_RESOLUTION:'720p' })
  expect(() => requireOpenAIKey(env)).toThrow('not configured')
 })

 it('parses boolean strings rather than treating false as truthy', () => {
  expect(parseServerEnv({ USE_MOCK_ETAPE_2: 'false' }).USE_MOCK_ETAPE_2).toBe(false)
  expect(parseServerEnv({ USE_MOCK_ETAPE_2: 'true' }).USE_MOCK_ETAPE_2).toBe(true)
  expect(() => parseServerEnv({ USE_MOCK_ETAPE_2: 'yes' })).toThrow()
  expect(() => parseServerEnv({ THINKER_MODEL: '' })).toThrow()
  expect(parseServerEnv({ OPENAI_API_KEY: '  ' }).OPENAI_API_KEY).toBeUndefined()
 })

 it('accepts server bindings and configured models without putting them in provider requests', () => {
  const env = parseServerEnv({
   OPENAI_API_KEY: 'placeholder-server-secret', THINKER_MODEL: 'project-thinker',
   IMAGE_MODEL: 'project-image', DB: {}, MEDIA: {},
  })
  expect(requireOpenAIKey(env)).toBe('placeholder-server-secret')
  expect(env.THINKER_MODEL).toBe('project-thinker')
  expect(env).not.toHaveProperty('DB')
 })
})

describe('Deterministic future-provider mocks', () => {
 it('creates fake Arabic word timestamps without any fetch', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  try {
   const provider = new MockVoiceoverProvider()
   const request = { script: 'هذا سيروم للعناية اليومية', language: 'ar' as const }
   const result = await provider.generate(request)
   expect(result).toEqual(await provider.generate(request))
   expect(result.audioUrl).toBe('mock://voiceover/audio.mp3')
   expect(result.durationSeconds).toBe(2)
   expect(result.wordTimestamps).toEqual([
    { word: 'هذا', start: 0, end: 0.5 }, { word: 'سيروم', start: 0.5, end: 1 },
    { word: 'للعناية', start: 1, end: 1.5 }, { word: 'اليومية', start: 1.5, end: 2 },
   ])
   expect(fetchSpy).not.toHaveBeenCalled()
  } finally { fetchSpy.mockRestore() }
 })

 it('returns repeatable mock task IDs and explicit fake completed URLs without any fetch', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  try {
   const provider = new MockVideoGenerationProvider()
   const request = { firstFrameUrl: 'mock://frame/image.jpg', motionPrompt: 'Restrained natural motion', durationSeconds: 10, aspectRatio: '9:16' as const }
   const result = await provider.generate(request)
   expect(result).toEqual(await new MockVideoGenerationProvider().generate(request))
   expect(result.status).toBe('queued')
   expect(await provider.getStatus(result.taskId)).toEqual({
    taskId: result.taskId, status: 'completed', videoUrl: 'mock://video/' + result.taskId + '.mp4',
   })
   expect(await provider.getStatus('unknown')).toEqual({ taskId: 'unknown', status: 'failed' })
   expect(fetchSpy).not.toHaveBeenCalled()
  } finally { fetchSpy.mockRestore() }
 })
})

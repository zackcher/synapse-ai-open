import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleThinkerRoute } from '../src/server/routes/thinker'
import { ThinkerOutputSchema } from '../src/domain/thinker/thinker.schema'
import { countScriptWords } from '../src/domain/thinker/thinker.utils'
import type { ThinkerOutput } from '../src/domain/thinker/thinker.types'
import type { ThinkerResponsesRequest } from '../src/domain/thinker/thinker.service'
import { klingToken } from '../cloudflare/native/providers'
import { advance, submit } from '../cloudflare/native/jobs'
import type { Env, CloudJob } from '../cloudflare/native/types'
import type { CloudStore } from '../cloudflare/native/store'

const manualPayload = {
 product: 'Premium facial serum',
 goal: 'Create an authentic UGC ad that introduces the serum naturally',
 format: '9:16', duration: 10, language: 'ar-MA',
 targetAudience: 'Women 20-40', creatorGender: 'woman', environment: 'home'
}
const darijaScript = 'هاد السيروم كنخليه قريب مني فروتيني اليومي القارورة سهلة فاليد وكنقدمو ليكم فالدّار بطريقة طبيعية وبسيطة بلا مبالغة ولا تصنّع'
const direction = (): ThinkerOutput => ({
 version: '1.0',
 creative_direction: {
  concept: 'An everyday Moroccan creator naturally introduces a facial serum in her lived-in home.',
  hook: 'A simple introduction from a real daily routine.',
  visual_style: 'Moroccan Natural UGC with polished photographic quality and natural skin texture.',
  presenter_direction: 'An everyday North African woman in contemporary clothing, direct eye contact and a relaxed expression and slightly parted lips showing a subtle hint of realistic, softly shaded teeth.',
  environment_direction: 'An ordinary contemporary Moroccan home with realistic furniture and subtle household objects, clean and lived-in.',
  camera_direction: 'Eye-level medium close-up with Sony A7S III photographic character, crisp face focus and a recognizable softly focused background.',
  lighting_direction: 'Soft household daylight, believable skin tones, gentle shadows and realistic depth.'
 },
 visual_track: {
  image_prompt: 'Vertical 9:16 mobile-first Moroccan Natural UGC photograph of a realistic everyday North African woman wearing contemporary casual clothing in an ordinary lived-in Moroccan home. She looks directly at the viewer with a relaxed expression and slightly parted lips showing a subtle hint of realistic, softly shaded teeth, holding a facial serum naturally at chest height with plausible grip and hand anatomy. Eye-level medium close-up, Sony A7S III photographic character, crisp face focus, recognizable gently softened household background. Soft daylight shows natural skin texture, believable skin tones and gentle shadows. Leave useful negative space and keep the product visible with realistic proportions. Avoid luxury staging, traditional clothing, exaggerated smiles, open mouth, glossy retouching and extra branding.',
  kling_motion_prompt: 'Subtle handheld creator feel; natural breathing, blinking, minimal head nods and upper-body movement. Preserve facial identity, product geometry and hand anatomy; stable background. No face warping, product deformation, hand mutation, excessive head movement, dramatic camera movement, morphing or sudden zooms.'
 },
 audio_track: {
  video_script: darijaScript, estimated_word_count: 20,
  target_duration_seconds: 10, language: 'ar-MA'
 },
 generation_constraints: {
  aspect_ratio: '9:16', natural_slightly_parted_lips_start_frame: true,
  preserve_product_identity: false, avoid_luxury_staging: true
 }
})
const completed = (output: unknown) => ({ status: 'completed', output_text: JSON.stringify(output) })
const client = (create: (request: ThinkerResponsesRequest) => Promise<unknown>) => ({
 openai: { responses: { create } }, model: 'mock-thinker-model'
})
let externalFetch: ReturnType<typeof vi.fn>
beforeEach(() => {
 externalFetch = vi.fn(async () => { throw Error('Unexpected external fetch: route tests must remain local and mocked.') })
 vi.stubGlobal('fetch', externalFetch)
})
afterEach(() => {
 expect(externalFetch).not.toHaveBeenCalled()
 vi.unstubAllGlobals()
 vi.restoreAllMocks()
})

describe('POST /api/thinker route contract', () => {
 it('returns the exact supplied manual payload as strict validated success using mocked OpenAI', async () => {
  const create = vi.fn(async (_request: ThinkerResponsesRequest) => completed(direction()))
  const response = await handleThinkerRoute(manualPayload, client(create))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const body = await response.json()
  expect(Object.keys(body).sort()).toEqual(['data', 'success'])
  expect(body.success).toBe(true)
  expect(ThinkerOutputSchema.parse(body.data)).toEqual(direction())
  expect(countScriptWords(body.data.audio_track.video_script)).toBe(20)
  expect(body.data.audio_track.language).toBe('ar-MA')
  expect(body.data.visual_track.kling_motion_prompt.length).toBeLessThanOrEqual(500)
  expect(create).toHaveBeenCalledTimes(1)
  const request = create.mock.calls[0]![0] as ThinkerResponsesRequest
  expect(request.text.format).toMatchObject({ type: 'json_schema', strict: true })
  expect(request.instructions).toContain('MOROCCAN NATURAL UGC')
  expect(request.instructions).toContain('slightly parted lips showing a subtle, natural hint of realistic, softly shaded teeth (never overly bright or glowing white)')
  expect(request.instructions).toContain('targetWords=20, minWords=17, maxWords=23')
  expect(request).not.toHaveProperty('tools')
  expect(request).not.toHaveProperty('tool_choice')
 })
 it('rejects an invalid project and unknown fields before any provider request', async () => {
  const create = vi.fn(async (_request: ThinkerResponsesRequest) => completed(direction()))
  for (const input of [{ ...manualPayload, product: 'x' }, { ...manualPayload, unsupported: true }]) {
   const response = await handleThinkerRoute(input, client(create))
   expect(response.status).toBe(400)
   expect(await response.json()).toMatchObject({ success: false, code: 'INVALID_PROJECT_INPUT' })
  }
  expect(create).not.toHaveBeenCalled()
 })
 it('returns 502 after one schema repair instead of accepting malformed output', async () => {
  const create = vi.fn(async (_request: ThinkerResponsesRequest) => ({ status: 'completed', output_text: '{"version":"0.1"}' }))
  const response = await handleThinkerRoute(manualPayload, client(create))
  expect(response.status).toBe(502)
  expect(await response.json()).toMatchObject({ success: false, code: 'THINKER_INVALID_OUTPUT' })
  expect(create).toHaveBeenCalledTimes(2)
  const repair = create.mock.calls[1]![0] as ThinkerResponsesRequest
  expect(repair.input[0]!.content[0]).toMatchObject({ type: 'input_text' })
  expect(JSON.parse((repair.input[0]!.content[0] as { text: string }).text).correction).toBeDefined()
 })
 it('returns 502 when actual script timing still fails after one repair', async () => {
  const tooLong = direction()
  tooLong.audio_track.video_script = Array(50).fill('كلمة').join(' ')
  tooLong.audio_track.estimated_word_count = 20
  const create = vi.fn(async (_request: ThinkerResponsesRequest) => completed(tooLong))
  const response = await handleThinkerRoute(manualPayload, client(create))
  expect(response.status).toBe(502)
  const body = await response.json()
  expect(body).toMatchObject({ success: false, code: 'THINKER_INVALID_OUTPUT' })
  expect(body.error).toContain('50 words')
  expect(body.error).toContain('17–23')
  expect(create).toHaveBeenCalledTimes(2)
 })
 it('accepts one successful correction and reports the actual spoken word count', async () => {
  const tooShort = direction()
  tooShort.audio_track.video_script = 'هاد السيروم'
  const repaired = direction()
  repaired.audio_track.estimated_word_count = 19
  const create = vi.fn().mockResolvedValueOnce(completed(tooShort)).mockResolvedValueOnce(completed(repaired))
  const response = await handleThinkerRoute(manualPayload, client(create))
  expect(response.status).toBe(200)
  expect((await response.json()).data.audio_track.estimated_word_count).toBe(20)
  expect(create).toHaveBeenCalledTimes(2)
 })
 it('maps quota failure to safe 429 without leaking key or retrying', async () => {
  const secret = 'sk-route-secret-fixture'
  const failure = Object.assign(new Error('Insufficient quota for ' + secret), { code: 'insufficient_quota' })
  const create = vi.fn(async (_request: ThinkerResponsesRequest) => { throw failure })
  const response = await handleThinkerRoute(manualPayload, { ...client(create), secret })
  expect(response.status).toBe(429)
  const body = await response.json()
  expect(body).toMatchObject({ success: false, code: 'insufficient_quota' })
  expect(body.error).toContain('[redacted]')
  expect(JSON.stringify(body)).not.toContain(secret)
  expect(body).not.toHaveProperty('stack')
  expect(create).toHaveBeenCalledTimes(1)
 })
 it('returns safe configuration errors without calling a future provider', async () => {
  const failure = Object.assign(new Error('Configure the server OpenAI secret.'), { code: 'configuration_required' })
  const create = vi.fn(async (_request: ThinkerResponsesRequest) => { throw failure })
  const response = await handleThinkerRoute(manualPayload, client(create))
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ success: false, code: 'configuration_required', error: failure.message })
  expect(create).toHaveBeenCalledTimes(1)
 })
})

describe('Étape 2 legacy execution gates', () => {
 const env = (flag?: string) => ({
  USE_MOCK_ETAPE_2: flag, SYNAPSE_ENABLE_GENERATION: 'true',
  SYNAPSE_KLING_ACCESS_KEY: 'fake-test-access', SYNAPSE_KLING_SECRET_KEY: 'fake-test-secret',
  SYNAPSE_SHOTSTACK_KEY: 'fake-test-render-key'
 }) as Env
 it('blocks Kling authentication when mock mode is true or omitted', async () => {
  for (const flag of ['true', undefined]) {
   await expect(klingToken(env(flag))).rejects.toThrow('mock-only')
  }
 })
 it('blocks new live video submission before creating a database job', async () => {
  const createJob = vi.fn()
  const store = { env: env('true'), createJob } as unknown as CloudStore
  await expect(submit(store, 'video', 'project', 'request', {})).rejects.toThrow('mock-only')
  expect(createJob).not.toHaveBeenCalled()
 })
 it('suspends queued Kling and editing jobs without fetching provider status or rendering', async () => {
  for (const phase of [undefined, 'editing']) {
   const job: CloudJob = {
    id: 'job', owner: 'owner', requestId: 'request', kind: 'video',
    projectId: 'project', state: 'queued', providerId: 'old-provider-id', params: { phase },
    result: null, error: null, nextPoll: 0, leaseUntil: 0,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
   }
   const saveJob = vi.fn(async (_job: CloudJob, patch: Partial<CloudJob>) => ({ ..._job, ...patch }))
   const claim = vi.fn()
   const store = { env: env('true'), saveJob, claim } as unknown as CloudStore
   const result = await advance(store, job, 'https://studio.example.com')
   expect(result.state).toBe('needs_review')
   expect(result.error).toContain('No live video or renderer status call was made')
   expect(claim).not.toHaveBeenCalled()
   expect(saveJob).toHaveBeenCalledTimes(1)
  }
 })
})

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import initSqlJs, { type Database } from 'sql.js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import type { Env, CloudJob } from '../cloudflare/native/types'
import { CloudStore } from '../cloudflare/native/store'
import { command } from '../cloudflare/native/api'
import { handle, authenticate } from '../cloudflare/worker'
import { saveProject, savePrompt, startThinker, startImage, phase1State, advancePhase1 } from '../cloudflare/native/phase1'
import { EMPTY_PHASE1_BRIEF } from '../src/shared/phase1'
import type { Phase1Brief } from '../src/shared/phase1'

vi.mock('jose', async importOriginal => {
 const actual = await importOriginal<typeof import('jose')>()
 return { ...actual, jwtVerify: vi.fn(async (token: string) => ({ payload: { sub: token } })) }
})

const origin = 'https://studio.example.com'
const secret = 'sk-private-phase1-fixture-do-not-disclose'
const photo = new Uint8Array(readFileSync('samples/output/intro-frame.png'))
const encodedPhoto = Buffer.from(photo).toString('base64')

function pngFixture(width: number, height: number) {
 const crc = (bytes: Buffer) => { let result = 0xffffffff; for (const byte of bytes) { result ^= byte; for (let bit = 0; bit < 8; bit++) result = (result >>> 1) ^ ((result & 1) ? 0xedb88320 : 0) } return (result ^ 0xffffffff) >>> 0 }
 const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), hash = Buffer.alloc(4); size.writeUInt32BE(data.length); hash.writeUInt32BE(crc(body)); return Buffer.concat([size, body, hash]) }
 const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6
 const pixels = Buffer.alloc((width * 4 + 1) * height, 247)
 for (let row = 0; row < height; row++) { pixels[row * (width * 4 + 1)] = 0; for (let x = 0; x < width; x++) pixels[row * (width * 4 + 1) + x * 4 + 4] = 255 }
 return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]))
}
// Local deterministic PNG fixtures emulate provider bytes only inside these tests.
const generatedPhoto = pngFixture(864, 1536)
const encodedGenerated = Buffer.from(generatedPhoto).toString('base64')

let SQL: Awaited<ReturnType<typeof initSqlJs>>
beforeAll(async () => { SQL = await initSqlJs({ locateFile: () => resolve('node_modules/sql.js/dist/sql-wasm.wasm') }) })
afterEach(() => vi.restoreAllMocks())

// Exercise production SQL verbatim rather than approximating D1 filtering or locks.
function d1(db: Database) {
 return {
 async batch(statements: Array<{ run(): Promise<unknown> }>) {
  db.run('BEGIN'); try { const results = []; for (const statement of statements) results.push(await statement.run()); db.run('COMMIT'); return results }
  catch (error) { db.run('ROLLBACK'); throw error }
 },
 prepare(sql: string) {
  const statement = (values: any[] = []) => ({
   bind(...args: any[]) { return statement(args) },
   async all() {
    const query = db.prepare(sql), results: any[] = []; query.bind(values)
    try { while (query.step()) results.push(query.getAsObject()) } finally { query.free() }
    return { results, success: true, meta: {} }
   },
   async first() {
    const query = db.prepare(sql); query.bind(values)
    try { return query.step() ? query.getAsObject() : null } finally { query.free() }
   },
   async run() { db.run(sql, values); return { success: true, meta: { changes: db.getRowsModified() } } },
  })
  return statement()
 } }
}
function bucket() {
 const objects = new Map<string, { bytes: Uint8Array; httpMetadata: any; customMetadata: any }>()
 return { objects,
  async put(key: string, value: any, options: any = {}) {
   const bytes = value instanceof Uint8Array ? value : new Uint8Array(await new Response(value).arrayBuffer())
   objects.set(key, { bytes, httpMetadata: options.httpMetadata || {}, customMetadata: options.customMetadata || {} })
   return { key, size: bytes.length }
  },
  async get(key: string) {
   const value = objects.get(key); if (!value) return null
   return { size: value.bytes.length, body: new Response(new Uint8Array(value.bytes).buffer).body,
    arrayBuffer: async () => new Uint8Array(value.bytes).buffer, httpMetadata: value.httpMetadata }
  },
  async head(key: string) { const value = objects.get(key); return value ? { size: value.bytes.length, httpMetadata: value.httpMetadata } : null },
  async delete(key: string) { objects.delete(key) },
 }
}
function fixture(extra: Partial<Env> = {}) {
 const db = new SQL.Database()
 db.run(readFileSync('cloudflare/migrations/0002_worker_native.sql', 'utf8'))
 db.run(readFileSync('cloudflare/migrations/0003_phase1.sql', 'utf8'))
 const MEDIA = bucket()
 const env = {
  DB: d1(db), MEDIA, ASSETS: { fetch: vi.fn(async () => new Response('fixture-app')) },
  ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', ACCESS_AUD: 'phase1-audience', SYNAPSE_PUBLIC_ORIGIN: origin,
  SYNAPSE_ACTIVE_PHASE: 'image-mvp', SYNAPSE_PHASE1_ENABLED: 'true',
  OPENAI_API_KEY: secret, THINKER_MODEL: 'gpt-6.1-sol', IMAGE_MODEL: 'gpt-image-2.5-sunburst',
  ...extra,
 } as unknown as Env
 return { db, MEDIA, env, store: new CloudStore(env, 'alice') }
}
const brief = (patch: Partial<Phase1Brief> = {}): Phase1Brief => ({
 ...EMPTY_PHASE1_BRIEF, productName: 'Skincare serum', productDescription: 'A glass serum bottle with a white label',
 creativeRequest: 'Create a premium UGC advertising image of a woman naturally presenting a skincare serum.',
 goal: 'Product advertising', audience: 'Adults interested in simple skincare', language: 'en', format: 'story',
 presenterStyle: 'Natural adult creator', ...patch,
})
const direction = {version:'1.0',creative_direction:{concept:'A Moroccan adult creator presents the supplied serum in a contemporary lived-in home.',hook:'A simple everyday introduction',visual_style:'Moroccan Natural UGC photography',presenter_direction:'Natural skin texture, direct eye contact, relaxed expression and slightly parted lips with naturally shaded teeth.',environment_direction:'Contemporary Moroccan home with ordinary furniture.',camera_direction:'Eye-level medium close-up, Sony A7S III photographic character.',lighting_direction:'Soft natural window light with believable skin tones.'},visual_track:{image_prompt:'Vertical 9:16 Moroccan Natural UGC photograph of an adult woman naturally holding the supplied skincare serum at chest height in a contemporary lived-in home. Natural skin texture, slightly parted lips with softly shaded natural teeth, eye-level medium close-up, everyday clothes and soft window light. Preserve bottle geometry, label, colors and proportions.',kling_motion_prompt:'Subtle handheld creator feel, natural breathing and blinking, minimal nods. Preserve face, product geometry and hands with a stable background. No face warping, product deformation, hand mutation, morphing, sudden zooms or dramatic movement.'},audio_track:{video_script:'I like keeping my skincare routine simple. This serum fits naturally on my shelf, and the bottle is easy to hold. Let me show you how it looks in my everyday routine.',estimated_word_count:34,target_duration_seconds:15,language:'en'},generation_constraints:{aspect_ratio:'9:16',natural_slightly_parted_lips_start_frame:true,preserve_product_identity:true,avoid_luxury_staging:true}};
const thinkerResult = (text = JSON.stringify(direction)) => ({ id: 'resp-thinker', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] })
const imageResult = () => ({ id: 'resp-image', status: 'completed', output: [{ type: 'image_generation_call', result: encodedGenerated }] })
function provider() {
 return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, options) => {
  const url = String(input)
  if (options?.method === 'POST' && url === 'https://api.openai.com/v1/responses') {
   const body = JSON.parse(options.body as string)
   return Response.json({ id: body.tools?.some((tool: any) => tool.type === 'image_generation') ? 'resp-image' : 'resp-thinker', status: 'queued' })
  }
  if (url === 'https://api.openai.com/v1/responses/resp-thinker') return Response.json(thinkerResult())
  if (url === 'https://api.openai.com/v1/responses/resp-image') return Response.json(imageResult())
  throw Error('Unexpected external request: ' + url)
 })
}
async function due(store: CloudStore, id: string) {
 const job = await store.job(id); if (!job) throw Error('Missing test job')
 return store.saveJob(job, { nextPoll: Date.now() - 1, leaseUntil: 0 })
}
async function finish(store: CloudStore, id: string) {
 await advancePhase1(store, await due(store, id))
 return (await phase1State(store)).generations.find(g => g.id === id)!
}
async function readyThinker(store: CloudStore, input = brief()) {
 const generation = await startThinker(store, { requestId: crypto.randomUUID(), brief: input, action: 'create' })
 return finish(store, generation.id)
}
const imageArgs = (generation: any, patch: any = {}) => ({
 projectId: generation.projectId, requestId: crypto.randomUUID(), prompt: generation.prompt, format: generation.brief.format,
 productIds: generation.brief.productIds, referenceIds: generation.brief.referenceIds, parentId: generation.id, action: 'generate', ...patch,
})
function sqlRows(db: Database, table: string) {
 const query = db.prepare('SELECT * FROM ' + table), rows: any[] = []
 try { while (query.step()) rows.push(query.getAsObject()) } finally { query.free() }
 return rows
}

describe('Phase 1 persistent OpenAI workflow', () => {
 it('uses only Responses structured text for the Thinker and waits for explicit image generation', async () => {
  const { store, MEDIA } = fixture(), fetcher = provider()
  const pending = await startThinker(store, { requestId: crypto.randomUUID(), brief: brief(), action: 'create' })
  expect(pending.type).toBe('thinker'); expect(pending.status).toBe('queued')
  const job = await store.job(pending.id); expect(job).toMatchObject({ kind: 'script', params: { phase1: true }, providerId: 'resp-thinker' })
  const submission = JSON.parse(fetcher.mock.calls[0][1]!.body as string)
  expect(submission).toMatchObject({ model: 'gpt-6.1-sol', background: true, store: true, text: { format: { type: 'json_schema', strict: true } } })
  expect(submission.tools || []).not.toContainEqual(expect.objectContaining({ type: 'image_generation' }))
  const input = JSON.stringify(submission.input)
  expect(input).toContain('Skincare serum'); expect(input).toContain('Adults interested in simple skincare'); expect(input).toContain('9:16')
  const completed = await finish(store, pending.id)
  expect(completed).toMatchObject({ status: 'ready', thinkerOutput: expect.objectContaining({version:'1.0',visual_track:direction.visual_track}), prompt: direction.visual_track.image_prompt })
  expect(MEDIA.objects.size).toBe(0)
  expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
 })

 it('saves an edited prompt, carries actual R2 references, stores real provider bytes and restores creations after restart', async () => {
  const { store, env, db, MEDIA } = fixture(), fetcher = provider()
  const project = await saveProject(store, { brief: brief() })
  const imported = await command(store, 'assets.import', { projectId: project.id, files: [{ name: 'Serum.png', base64: encodedPhoto }] }, origin)
  expect(imported.errors).toEqual([])
  const input = brief({ productIds: [imported.assets[0].id] })
  const pending = await startThinker(store, { projectId: project.id, requestId: crypto.randomUUID(), brief: input, action: 'create' })
  const thinker = await finish(store, pending.id), edited = direction.visual_track.image_prompt + ' Use an uncluttered warm-white workspace.'
  await savePrompt(store, { generationId: thinker.id, prompt: edited })
  const generation = await startImage(store, imageArgs({ ...thinker, prompt: edited }))
  const posts = fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')
  expect(posts).toHaveLength(2)
  const submission = JSON.parse(posts[1][1]!.body as string), tool = submission.tools.find((entry: any) => entry.type === 'image_generation')
  expect(tool).toMatchObject({ model: 'gpt-image-2.5-sunburst', size: '864x1536' })
  expect(JSON.stringify(submission.input)).toContain(edited); expect(JSON.stringify(submission.input)).toContain('9:16')
  expect(JSON.stringify(submission.input)).toContain('data:image/png;base64,' + encodedPhoto)
  const completed = await finish(new CloudStore(env, store.owner), generation.id)
  expect(completed).toMatchObject({ type: 'image', status: 'ready', width: 864, height: 1536, prompt: edited })
  expect(completed.assetId).toBeTruthy()
  expect(MEDIA.objects.get(store.key(completed.assetId!))?.bytes).toEqual(generatedPhoto)
  expect(MEDIA.objects.get(store.key(imported.assets[0].id))?.bytes).toEqual(photo)
  const records = sqlRows(db, 'synapse_generations')
  expect(records).toHaveLength(2); expect(JSON.stringify(records)).toContain(store.key(completed.assetId!))
  const restored = await phase1State(new CloudStore(env, store.owner))
  expect(restored.generations.find(g => g.id === completed.id)).toMatchObject({ status: 'ready', assetId: completed.assetId })
  expect(JSON.stringify(restored)).not.toContain(secret)
 })

 it('deduplicates repeated request IDs and rejects another paid job while a project is active', async () => {
  const { store } = fixture(), fetcher = provider()
  const project = await saveProject(store, { brief: brief() })
  const args = { projectId: project.id, requestId: crypto.randomUUID(), brief: brief(), action: 'create' }
  const first = await startThinker(store, args), repeated = await startThinker(store, args)
  expect(repeated.id).toBe(first.id)
  await expect(startThinker(store, { ...args, requestId: crypto.randomUUID() })).rejects.toThrow(/active|running|finish|wait/i)
  expect(fetcher).toHaveBeenCalledTimes(1)
  const job = await store.job(first.id); expect(job?.params.phase1).toBe(true)
 })

 it('serializes racing requests through D1 so only one project generation can be submitted', async () => {
  const { store } = fixture(), fetcher = provider()
  const project = await saveProject(store, { brief: brief() })
  const results = await Promise.allSettled([1, 2].map(() => startThinker(store, {
   projectId: project.id, requestId: crypto.randomUUID(), brief: brief(), action: 'create',
  })))
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter(r => r.status === 'rejected')).toHaveLength(1)
  expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
 })

 it('validates inputs, parent context and ownership before making provider requests', async () => {
  const { store, env } = fixture(), fetcher = provider()
  await expect(startThinker(store, { requestId: crypto.randomUUID(), brief: brief({ creativeRequest: '' }), action: 'create' })).rejects.toThrow()
  const thinker = await readyThinker(store), before = fetcher.mock.calls.length
  await expect(startImage(store, imageArgs(thinker, { parentId: undefined }))).rejects.toThrow(/thinker|concept|parent|direction|prompt/i)
  await expect(startImage(new CloudStore(env, 'bob'), imageArgs(thinker))).rejects.toThrow(/account|unavailable|project/i)
  const other = await saveProject(store, { brief: brief({ productName: 'Other product' }) })
  const asset = (await command(store, 'assets.import', { projectId: other.id, files: [{ name: 'Other.png', base64: encodedPhoto }] }, origin)).assets[0]
  await expect(startImage(store, imageArgs(thinker, { productIds: [asset.id] }))).rejects.toThrow(/collection|project|reference|brief/i)
  expect(fetcher).toHaveBeenCalledTimes(before)
 })

 it('keeps malformed Thinker JSON and missing image outputs as visible failures with no sample fallback', async () => {
  const { store, MEDIA } = fixture()
  const fetcher = provider()
  const pending = await startThinker(store, { requestId: crypto.randomUUID(), brief: brief(), action: 'create' })
  fetcher.mockResolvedValueOnce(Response.json(thinkerResult('{broken-json'))).mockResolvedValueOnce(Response.json(thinkerResult('{broken-json')))
  const failed = await finish(store, pending.id)
  expect(failed.status).toBe('failed'); expect(failed.error).toMatch(/JSON|structured|creative direction/i)
  expect(failed.concept).toBeNull(); expect(MEDIA.objects.size).toBe(0)
  const thinker = await readyThinker(store), image = await startImage(store, imageArgs(thinker))
  fetcher.mockResolvedValueOnce(Response.json({ status: 'completed', output: [] }))
  const missing = await finish(store, image.id)
  expect(missing.status).toBe('failed'); expect(missing.error).toMatch(/image|output/i)
  expect(missing.assetId).toBeNull(); expect(MEDIA.objects.size).toBe(0)
 })

 it('surfaces billing errors without credentials and does not substitute a stock image', async () => {
  const { store, MEDIA } = fixture()
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
   error: { code: 'insufficient_quota', type: 'insufficient_quota', message: 'You exceeded your current quota, please check your plan and billing details. ' + secret },
  }, { status: 429 }))
  const generation = await startThinker(store, { requestId: crypto.randomUUID(), brief: brief(), action: 'create' })
  expect(generation.status).toBe('failed'); expect(generation.error).toMatch(/quota|billing/i)
  expect(generation.error).not.toContain(secret)
  expect(JSON.stringify(await phase1State(store))).not.toContain(secret)
  expect(MEDIA.objects.size).toBe(0); expect(fetcher).toHaveBeenCalledTimes(1)
 })

 it('does not automatically retry an ambiguous provider submission after a network failure', async () => {
  const { store, env } = fixture(), fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Network disconnected'))
  const args = { requestId: crypto.randomUUID(), brief: brief(), action: 'create' }
  const generation = await startThinker(store, args)
  expect(generation.status).toBe('needs_review'); expect(generation.error).toMatch(/network|timeout|dashboard|confirm|connection|interrupted|history/i)
  const repeated = await startThinker(store, { ...args, projectId: generation.projectId })
  expect(repeated.id).toBe(generation.id)
  await phase1State(new CloudStore(env, store.owner))
  expect(fetcher).toHaveBeenCalledTimes(1)
 })

 it('requires a secret before submission and exposes only safe configured model metadata', async () => {
  const { store } = fixture({ OPENAI_API_KEY: undefined }), fetcher = vi.spyOn(globalThis, 'fetch')
  const state = await phase1State(store)
  expect(state.configured).toBe(false); expect(state.models).toEqual({ thinker: 'gpt-6.1-sol', image: 'gpt-image-2.5-sunburst' })
  await expect(startThinker(store, { requestId: crypto.randomUUID(), brief: brief(), action: 'create' })).rejects.toThrow(/OPENAI_API_KEY|configure|secret/i)
  expect(fetcher).not.toHaveBeenCalled()
 })

 it('protects all Phase 1 routes with Access and same-origin mutation checks', async () => {
  const { env } = fixture()
  expect((await handle(new Request(origin + '/api/phase1'), env)).status).toBe(401)
  const authenticated = new Request(origin + '/api/phase1', { headers: { 'Cf-Access-Jwt-Assertion': 'alice' } })
  const state = await handle(authenticated, env); expect(state.status).toBe(200)
  expect(await state.text()).not.toContain(secret)
  const attacker = new Request(origin + '/api/thinker', { method: 'POST',
   headers: { 'Cf-Access-Jwt-Assertion': 'alice', Origin: 'https://attacker.example', 'X-Synapse-Web': '1', 'Content-Type': 'application/json' },
   body: JSON.stringify({ requestId: crypto.randomUUID(), brief: brief(), action: 'create' }),
  })
  expect((await handle(attacker, env)).status).toBe(403)
  const owner = await authenticate(new Request(origin, { headers: { 'Cf-Access-Jwt-Assertion': 'alice' } }), env)
  expect(owner).not.toBe('alice')
 })

 it('keeps future video generation and the legacy direct-image shortcut inactive in Phase 1', async () => {
  const { store } = fixture(), fetcher = vi.spyOn(globalThis, 'fetch')
  const project = await saveProject(store, { brief: brief() })
  for (const name of ['ugc.script', 'ugc.start', 'ugc.manualScript', 'image.start']) {
   await expect(command(store, name, { projectId: project.id }, origin)).rejects.toThrow(/Phase 1|coming soon|inactive|unavailable|not connected/i)
  }
  expect(fetcher).not.toHaveBeenCalled()
 })
})

it('uses configurable models and carries the generated image into a variation without using video duration', async () => {
 const { store } = fixture({ THINKER_MODEL: 'gpt-4.1-mini', IMAGE_MODEL: 'gpt-image-1.5' }), fetcher = provider()
 const thinker = await readyThinker(store, brief({ duration: 15 }))
 const original = await startImage(store, imageArgs(thinker))
 const completed = await finish(store, original.id)
 const variation = await startImage(store, imageArgs(completed, { action: 'variation', prompt: completed.prompt + ' Try a closer camera framing.' }))
 expect(variation.parentId).toBe(completed.id)
 const posts = fetcher.mock.calls.filter(([, options]) => options?.method === 'POST').map(([, options]) => JSON.parse(options!.body as string))
 expect(posts[0].model).toBe('gpt-4.1-mini')
 expect(posts[1].tools[0]).toMatchObject({ model: 'gpt-image-1.5', size: '864x1536' })
 expect(JSON.stringify(posts[1].input)).not.toMatch(/duration|90 seconds/i)
 expect(JSON.stringify(posts[2].input)).toContain('data:image/png;base64,' + encodedGenerated)
 expect((await phase1State(store)).models).toEqual({ thinker: 'gpt-4.1-mini', image: 'gpt-image-1.5' })
})

it('serves persisted generated images and downloads only to the authenticated owner', async () => {
 const { env } = fixture(), fetcher = provider()
 const identity = new Request(origin, { headers: { 'Cf-Access-Jwt-Assertion': 'alice' } })
 const store = new CloudStore(env, await authenticate(identity, env))
 const thinker = await readyThinker(store), pending = await startImage(store, imageArgs(thinker))
 const completed = await finish(store, pending.id)
 const path = '/api/assets/' + completed.assetId
 const preview = await handle(new Request(origin + path, { headers: { 'Cf-Access-Jwt-Assertion': 'alice' } }), env)
 expect(preview.status).toBe(200); expect(new Uint8Array(await preview.arrayBuffer())).toEqual(generatedPhoto)
 const download = await handle(new Request(origin + path + '?download=1', { headers: { 'Cf-Access-Jwt-Assertion': 'alice' } }), env)
 expect(download.status).toBe(200); expect(download.headers.get('content-disposition')).toMatch(/attachment; filename=/)
 expect(new Uint8Array(await download.arrayBuffer())).toEqual(generatedPhoto)
 expect((await handle(new Request(origin + path), env)).status).toBe(401)
 expect((await handle(new Request(origin + path, { headers: { 'Cf-Access-Jwt-Assertion': 'bob' } }), env)).status).toBe(404)
 expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(2)
})

it('rejects invalid uploaded image bytes without retaining an asset or calling OpenAI', async () => {
 const { store, MEDIA } = fixture(), fetcher = vi.spyOn(globalThis, 'fetch')
 const project = await saveProject(store, { brief: brief() })
 const result = await command(store, 'assets.import', { projectId: project.id, files: [{ name: 'fake.png', base64: Buffer.from('this is not an image').toString('base64') }] }, origin)
 expect(result.assets).toEqual([]); expect(result.errors).toHaveLength(1)
 expect(MEDIA.objects.size).toBe(0); expect(await store.all('assets')).toEqual([])
 expect(fetcher).not.toHaveBeenCalled()
})

it('retries temporary R2 ingestion failure without submitting another provider generation', async () => {
 const { store, MEDIA } = fixture(), fetcher = provider()
 const thinker = await readyThinker(store), pending = await startImage(store, imageArgs(thinker))
 const put = vi.spyOn(MEDIA, 'put').mockRejectedValueOnce(new Error('R2 temporary write failure'))
 const interrupted = await finish(store, pending.id)
 expect(interrupted.status).toBe('running'); expect(interrupted.error).toContain('R2 temporary write failure')
 expect(interrupted.assetId).toBeNull()
 const retried = await finish(store, pending.id)
 expect(retried.status).toBe('ready'); expect(MEDIA.objects.get(store.key(retried.assetId!))?.bytes).toEqual(generatedPhoto)
 expect(put).toHaveBeenCalledTimes(2)
 expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(2)
 expect(fetcher.mock.calls.filter(([input]) => String(input).endsWith('/responses/resp-image'))).toHaveLength(2)
})

it('reconciles D1 completion failure using the same deterministic R2 key and one provider generation', async () => {
 const { store, env, MEDIA, db } = fixture(), fetcher = provider()
 const thinker = await readyThinker(store), pending = await startImage(store, imageArgs(thinker))
 const batch = vi.spyOn(env.DB, 'batch').mockRejectedValueOnce(new Error('D1 temporary commit failure'))
 const interrupted = await finish(store, pending.id)
 expect(interrupted.status).toBe('running'); expect(interrupted.error).toContain('D1 temporary commit failure')
 expect(interrupted.assetId).toBeNull()
 expect(MEDIA.objects.size).toBe(1)
 const retried = await finish(store, pending.id)
 expect(retried.status).toBe('ready'); expect(MEDIA.objects.size).toBe(1)
 expect((await store.all('assets')).map((asset: any) => asset.id)).toEqual([pending.id])
 const saved = sqlRows(db, 'synapse_generations').find(row => row.id === pending.id)
 expect(saved.status).toBe('ready'); expect(saved.output_r2_key).toBe(store.key(pending.id))
 expect(batch).toHaveBeenCalledTimes(3)
 expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(2)
})

it('preserves an accepted provider ID when persisting submission initially fails and never treats it as a safe fresh retry', async () => {
 const { store, env } = fixture(), fetcher = provider()
 vi.spyOn(env.DB, 'batch').mockRejectedValueOnce(new Error('D1 submission persistence failure'))
 const args = { requestId: crypto.randomUUID(), brief: brief(), action: 'create' }
 const pending = await startThinker(store, args), persisted = await store.job(pending.id)
 expect(['queued', 'running', 'needs_review']).toContain(pending.status)
 expect(persisted?.providerId).toBe('resp-thinker')
 const repeated = await startThinker(store, { ...args, projectId: pending.projectId })
 expect(repeated.id).toBe(pending.id)
 expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
})

const redirectConstructionError='TypeError: Invalid redirect value, must be one of "follow" or "manual" ("error" won\'t be implemented since it does not make sense at the edge)'
async function armRecovery(store:CloudStore,id:string){
 const job=(await store.job(id))!
 return store.saveJob(job,{state:'submitting',params:{...job.params,transportRecovery:'workers-redirect-20261015'},leaseUntil:0,nextPoll:Date.now()-1})
}
it('recovers an operator-armed unsent Thinker once and preserves the original generation',async()=>{
 const {store}=fixture(),fetcher=provider()
 fetcher.mockRejectedValueOnce(new TypeError(redirectConstructionError.replace('TypeError: ','')))
 const pending=await startThinker(store,{requestId:crypto.randomUUID(),brief:brief(),action:'create'})
 expect(pending.status).toBe('needs_review')
 const resumed=await advancePhase1(store,await armRecovery(store,pending.id))
 expect(resumed).toMatchObject({id:pending.id,providerId:'resp-thinker',state:'queued',params:{transportRecoveryAttempted:true}})
 const result=await finish(store,pending.id)
 expect(result).toMatchObject({id:pending.id,status:'ready',thinkerOutput:{...direction,audio_track:{...direction.audio_track,estimated_word_count:32}}})
 expect(fetcher.mock.calls.filter(([,o])=>o?.method==='POST')).toHaveLength(2) // First call threw before transmission.
 expect((await phase1State(store)).generations).toHaveLength(1)
})
it('does not recover an ambiguous network failure even when manually armed',async()=>{
 const {store}=fixture(),fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValue(new TypeError('Network disconnected'))
 const pending=await startThinker(store,{requestId:crypto.randomUUID(),brief:brief(),action:'create'})
 const resumed=await advancePhase1(store,await armRecovery(store,pending.id))
 expect(resumed.state).toBe('needs_review')
 expect(fetcher).toHaveBeenCalledTimes(1)
})
it('never resubmits a recovery after its provider connection becomes ambiguous',async()=>{
 const {store}=fixture(),fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValueOnce(new TypeError(redirectConstructionError.replace('TypeError: ',''))).mockRejectedValue(new TypeError('Network disconnected'))
 const pending=await startThinker(store,{requestId:crypto.randomUUID(),brief:brief(),action:'create'})
 const first=await advancePhase1(store,await armRecovery(store,pending.id))
 expect(first.state).toBe('needs_review')
 await advancePhase1(store,await armRecovery(store,pending.id))
 expect(fetcher).toHaveBeenCalledTimes(2)
})
it('preserves the accepted response ID if the recovery persistence briefly fails',async()=>{
 const {store,env}=fixture(),fetcher=provider()
 fetcher.mockRejectedValueOnce(new TypeError(redirectConstructionError.replace('TypeError: ','')))
 const pending=await startThinker(store,{requestId:crypto.randomUUID(),brief:brief(),action:'create'})
 const originalBatch=env.DB.batch.bind(env.DB)
 let calls=0
 vi.spyOn(env.DB,'batch').mockImplementation(async statements=>{if(++calls===2)throw Error('Temporary D1 commit failure');return originalBatch(statements)})
 const resumed=await advancePhase1(store,await armRecovery(store,pending.id))
 expect(resumed).toMatchObject({providerId:'resp-thinker',state:'running',params:{transportRecoveryAttempted:true}})
 expect((await finish(store,pending.id)).status).toBe('ready')
 expect(fetcher.mock.calls.filter(([,o])=>o?.method==='POST')).toHaveLength(2)
})

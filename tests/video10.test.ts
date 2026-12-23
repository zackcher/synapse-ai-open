import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import initSqlJs from 'sql.js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { bucket, d1 } from './helpers/phase2-storage'
import { CloudStore } from '../cloudflare/native/store'
import type { Env } from '../cloudflare/native/types'
import { Phase2Store, startVideo, advancePhase2, phase2State, validateKlingOutput } from '../cloudflare/native/phase2'
import { videoEligibility, videoDurationForVoice } from '../src/shared/video-eligibility'
import { attenuateMp3Gain, durationMismatch } from '../src/domain/providers/elevenlabs/elevenlabs.utils'
import { klingSoundEndTime } from '../src/domain/providers/kling/kling.provider'
import { bytesBase64 } from '../src/domain/video/video-pipeline.service'
import { DEFAULT_MOTION_DIRECTION_PROMPT, DEFAULT_MOTION_NEGATIVE_PROMPT, VIDEO_OUTPUT_VALIDATION_ERROR, type VoiceGeneration, type VideoJob } from '../src/shared/phase2'
import type { Phase1Generation } from '../src/shared/phase1'
import { EMPTY_PHASE1_BRIEF } from '../src/shared/phase1'
import { handle } from '../cloudflare/worker'

vi.mock('jose', async original => ({
 ...await original<typeof import('jose')>(),
 jwtVerify: vi.fn(async (token: string) => ({ payload: { sub: token } })),
}))
let SQL: Awaited<ReturnType<typeof initSqlJs>>
beforeAll(async () => { SQL = await initSqlJs({ locateFile: () => resolve('node_modules/sql.js/dist/sql-wasm.wasm') }) })
afterEach(() => { vi.restoreAllMocks() })

function voice(patch: Partial<VoiceGeneration> = {}): VoiceGeneration {
 return {
  id: 'voice-10', owner: 'alice', projectId: 'project-10', requestId: 'voice-request', fingerprint: 'voice-fingerprint',
  revision: 0, leaseUntil: 0, createdAt: '2026-10-24T10:00:00.000Z', updatedAt: '2026-10-24T10:00:00.000Z',
  mock: false, error: null, status: 'completed', script: 'An approved ten second script.', language: 'en',
  voiceId: 'server-default', targetDuration: 10, durationSeconds: 9.7, audioKey: 'alice/projects/project-10/voice/voice-10.mp3',
  wordTimestamps: [{ word: 'Approved.', start: 0, end: 9.7 }], model: 'eleven_v4', ...patch,
 }
}
function savedImage(patch: Partial<Phase1Generation> = {}): Phase1Generation {
 return {
  id: 'image-15', projectId: 'project-10', type: 'image', status: 'ready', assetId: 'asset-15',
  brief: { ...EMPTY_PHASE1_BRIEF, duration: 15 }, stage: 'ready', error: null, prompt: 'Saved image prompt.',
  concept: null, thinkerOutput: { visual_track: { kling_motion_prompt: 'Subtle natural presenter movement.' } } as Phase1Generation['thinkerOutput'],
  thinkerModel: 'fixture', imageModel: 'fixture', createdAt: '2026-10-23T10:00:00.000Z', updatedAt: '2026-10-23T10:00:00.000Z', ...patch,
 }
}
function eligibility(patch: Partial<Parameters<typeof videoEligibility>[0]> = {}) {
 return videoEligibility({
  projectId: 'project-10', duration: 10, language: 'en', mock: false, klingConfigured: true,
  image: savedImage(), voices: [voice()], ...patch,
 })
}

describe('voice-matched video eligibility', () => {
 it('uses the current 10s project with an existing 15s image and approved real voice', () => {
  expect(eligibility()).toMatchObject({ ready: true, reason: null, voiceId: 'voice-10', duration: 10, voiceDuration: 9.7 })
 })
 it('selects the most recent qualifying voice despite newer failed and nonmatching voices', () => {
  const newest = voice({ id: 'new-failed', status: 'failed', error: 'Provider rejected voice.', createdAt: '2026-10-24T12:00:00.000Z' })
  const wrongLanguage = voice({ id: 'new-wrong-language', language: 'fr', createdAt: '2026-10-24T11:00:00.000Z' })
  expect(eligibility({ voices: [newest, wrongLanguage, voice()] })).toMatchObject({ ready: true, voiceId: 'voice-10' })
  expect(eligibility({ voices: [voice(), wrongLanguage, newest] })).toMatchObject({ ready: true, voiceId: 'voice-10' })
 })
 it('selects the newest qualifying saved voice even if an input array is unsorted', () => {
  const newer = voice({ id: 'newest-valid', createdAt: '2026-10-24T11:00:00.000Z' })
  expect(eligibility({ voices: [voice(), newer] })).toMatchObject({ ready: true, voiceId: 'newest-valid' })
 })
 it('accepts usable measured audio from a completed voice whose original target was 15s', () => {
  expect(eligibility({ voices: [voice({ targetDuration: 15 })] })).toMatchObject({ ready: true, duration: 10, voiceId: 'voice-10' })
 })
 it.each([[4,4],[5,5],[7,7],[4.47,5],[8.5,9]])('matches a %s-second voice to a %s-second Kling clip by default', (voiceSeconds,expected) => {
  expect(videoDurationForVoice(voiceSeconds)).toBe(expected)
  expect(eligibility({duration:undefined,voices:[voice({durationSeconds:voiceSeconds,wordTimestamps:[{word:'Speech',start:0,end:voiceSeconds}]})]})).toMatchObject({ready:true,duration:expected,voiceDuration:voiceSeconds})
 })
 it('allows a manual supported duration longer than the saved voice and rejects a shorter one', () => {
  expect(eligibility({duration:7,voices:[voice({durationSeconds:4,wordTimestamps:[{word:'Speech',start:0,end:4}]})]})).toMatchObject({ready:true,duration:7})
  const result=eligibility({duration:4,voices:[voice({durationSeconds:4.47,wordTimestamps:[{word:'Speech',start:0,end:4.47}]})]})
  expect(result.ready).toBe(false);expect(result.reason).toMatch(/at least 5 seconds/i)
 })
 it('rejects a voice longer than Kling’s 15-second limit and invalid manual lengths', () => {
  expect(eligibility({duration:undefined,voices:[voice({durationSeconds:15.5})]}).reason).toMatch(/15 seconds/i)
  expect(eligibility({duration:16}).reason).toMatch(/whole-second.*3 to 15/i)
 })
 it.each([4,5,7])('does not fail a %s-second voice just because the brief target differs',seconds=>expect(durationMismatch(seconds,10)).toBeNull())
 it('surfaces a failed saved voice instead of showing the generic empty-voice instruction', () => {
  const result = eligibility({ voices: [voice({ status: 'failed', error: 'Voice duration 6s does not fit 10s.' })] })
  expect(result.ready).toBe(false); expect(result.reason).toMatch(/failed|duration|6s|10s/i)
  expect(result.reason).not.toBe('Generate a voice first.')
 })
 it('does not depend on a local script draft matching the successful saved voice', () => {
  const input = { projectId: 'project-10', duration: 10, language: 'en', mock: false, klingConfigured: true,
   image: savedImage(), voices: [voice()], script: 'An unrelated unsent local draft.' }
  expect(videoEligibility(input as Parameters<typeof videoEligibility>[0])).toMatchObject({ ready: true, voiceId: 'voice-10' })
 })
 it.each([8.5,10.15])('rounds a %s-second voice up only enough to contain it',durationSeconds=>{
  expect(eligibility({duration:undefined,voices:[voice({durationSeconds,wordTimestamps:[{word:'Speech',start:0,end:durationSeconds}]})]})).toMatchObject({ready:true,duration:Math.ceil(durationSeconds)})
 })
 it('gives a clear blocker for audio beyond Kling’s maximum',()=>{
  const result=eligibility({duration:undefined,voices:[voice({durationSeconds:16,wordTimestamps:[{word:'Speech',start:0,end:16}]})]})
  expect(result.ready).toBe(false);expect(result.reason).toMatch(/up to 15 seconds/i)
 })
 it('rejects spoken words continuing beyond the selected 10s target', () => {
  const result = eligibility({ voices: [voice({ durationSeconds: 10.1, wordTimestamps: [{ word: 'Too late', start: 9, end: 10.01 }] })] })
  expect(result.ready).toBe(false); expect(result.reason).toMatch(/spoken|speech|timestamp|duration|10/i)
 })
 it.each([
  ['Kling credentials', { klingConfigured: false }, /Kling/i],
  ['mock mode', { mock: true }, /mock|live|simulation/i],
  ['missing image', { image: null }, /image|frame/i],
  ['missing saved audio', { voices: [voice({ audioKey: undefined })] }, /audio|saved|voice/i],
  ['wrong project voice', { voices: [voice({ projectId: 'different-project' })] }, /project|voice/i],
 ])('shows a specific reason for %s', (_, patch, reason) => {
  const result = eligibility(patch as Partial<Parameters<typeof videoEligibility>[0]>)
  expect(result.ready).toBe(false); expect(result.reason).toMatch(reason)
 })
 it('uses the editable default motion direction when the selected image has no saved Thinker prompt',()=>{
  expect(eligibility({image:savedImage({thinkerOutput:undefined})})).toMatchObject({ready:true,reason:null,voiceId:'voice-10'})
 })
})

async function fixture() {
 const db = new SQL.Database()
 for (const file of ['0002_worker_native', '0003_phase1', '0004_phase2a', '0005_phase2_media'])
  db.run(readFileSync('cloudflare/migrations/' + file + '.sql', 'utf8'))
 const MEDIA = bucket()
 const env = { DB: d1(db), MEDIA, ASSETS: { fetch: vi.fn() }, USE_MOCK_ETAPE_2: 'false',
  OPENAI_API_KEY: 'fixture-openai', THINKER_MODEL: 'fixture-thinker',
  ELEVENLABS_API_KEY: 'fixture-eleven', ELEVENLABS_DEFAULT_VOICE_ID: 'fixture-voice', SYNAPSE_KLING_LEGACY_ENABLED:'true',SYNAPSE_KLING_LEGACY_CONFIRMED_AT:'2025-01-01T00:00:00Z',KLING_API_KEY: 'fixture-kling',
  KLING_BASE_URL: 'https://api-singapore.klingai.com', KLING_VIDEO_RESOLUTION: '720p',
  ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', ACCESS_AUD: 'aud' } as unknown as Env
 const owner = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('alice'))), v => v.toString(16).padStart(2, '0')).join('')
 const store = new CloudStore(env, owner), repo = new Phase2Store(store)
 const projectId = crypto.randomUUID(), imageId = crypto.randomUUID(), assetId = crypto.randomUUID()
 await store.put('projects', { id: projectId, name: '10-second video regression' })
 await store.put('phase1_projects', { id: projectId, brief: { ...EMPTY_PHASE1_BRIEF, productName: 'Sample product', creativeRequest: 'The presenter holds the portable SSD steadily in one hand.', duration: 10, format: 'story' }, latestThinkerId: crypto.randomUUID() })
 const image = savedImage({ id: imageId, projectId, assetId, brief: { ...EMPTY_PHASE1_BRIEF, duration: 15, format: 'story' } })
 db.run('INSERT INTO synapse_generations(owner,id,project_id,type,status,thinker_model,image_model,original_input,prompt,value,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
  [owner, imageId, projectId, 'image', 'ready', 'fixture', 'fixture', '{}', 'Saved image.', JSON.stringify(image), 'now', 'now'])
 await MEDIA.put(store.key(assetId), new Uint8Array([137, 80, 78, 71]))
 const savedVoice = voice({ id: crypto.randomUUID(), projectId, owner, audioKey: owner + '/projects/' + projectId + '/voice/approved.mp3' })
 await MEDIA.put(savedVoice.audioKey!, new Uint8Array(readFileSync('tests/fixtures/phase2-voice.mp3')), { httpMetadata: { contentType: 'audio/mpeg' } })
 await repo.insert('voiceover_generations', savedVoice)
 return { db, MEDIA, env, owner, store, repo, projectId, imageId, voice: savedVoice }
}
function task(id: string, status = 'submitted') {
 return { code: 0, data: { task_id: id, task_status: status,
  ...(status === 'succeed' ? { task_result: { videos: [{ id: id + '-video', url: 'https://p1-kling.klingai.com/' + id + '.mp4' }] } } : {}) } }
}
function transport(fail?: 'motion' | 'lip') {
 const calls: { url: string; body: any; method: string }[] = []
 let motionPolls = 0, lipPolls = 0
 vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
  const url = String(input), method = init?.method || 'GET', body = init?.body ? JSON.parse(String(init.body)) : null
  calls.push({ url, body, method })
  expect(init?.redirect).toBe('manual')
  if (url.endsWith('/image2video')) { if (fail === 'motion') throw Error('Motion submission response interrupted.'); return Response.json(task('motion-10')) }
  if (url.endsWith('/image2video/motion-10')) return Response.json(task('motion-10', ++motionPolls === 1 ? 'processing' : 'succeed'))
  if (url.endsWith('/identify-face')) return Response.json({ code: 0, data: { session_id: 'face-10', face_data: [{ face_id: '0', start_time: 0, end_time: 10000 }] } })
  if (url.endsWith('/advanced-lip-sync')) { if (fail === 'lip') throw Error('Lip submission response interrupted.'); return Response.json(task('lip-10')) }
  if (url.endsWith('/advanced-lip-sync/lip-10')) return Response.json(task('lip-10', ++lipPolls === 1 ? 'processing' : 'succeed'))
  if (url.includes('p1-kling.klingai.com')) {
   // Synthetic local 10s/720p fixtures, never provider-generated media.
   const bytes = readFileSync('tests/fixtures/video10-' + (url.includes('/lip-10.mp4') ? 'final' : 'motion') + '.mp4')
   return new Response(bytes, { headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(bytes.length) } })
  }
  throw Error('Unexpected outbound call in video-only test: ' + url)
 })
 return calls
}
function videoInput(f: Awaited<ReturnType<typeof fixture>>, requestId = crypto.randomUUID()) {
 return { projectId: f.projectId, imageGenerationId: f.imageId, voiceoverGenerationId: f.voice.id, route:'legacy_lipsync' as const, motionPrompt:DEFAULT_MOTION_DIRECTION_PROMPT, negativePrompt:DEFAULT_MOTION_NEGATIVE_PROMPT, requestId }
}
async function concurrentTick(f: Awaited<ReturnType<typeof fixture>>, id: string) {
 f.db.run("UPDATE video_jobs SET value=json_set(value,'$.leaseUntil',0,'$.nextPoll',0) WHERE id=?", [id])
 await Promise.all(Array.from({ length: 6 }, () => advancePhase2(f.store, 'video', id)))
 return f.repo.get<VideoJob>('video_jobs', id)
}

describe('10s/720p saved video pipeline', () => {
 it('keeps Kling voice-sync end time inside decoded MP3 duration despite encoder padding', () => {
  const endMs=klingSoundEndTime(4.466938775510203)
  expect(endMs).toBe(4416)
  expect(endMs).toBeLessThan(4440.816)
  expect(klingSoundEndTime(9.7)).toBe(9650)
 })
 it('accepts Kling standard 720p portrait dimensions when the long edge exceeds 720', () => {
  expect(() => validateKlingOutput({ duration: 5.042, width: 856, height: 1072, hasAudio: false }, { duration: 5, hasAudio: false, ratio: '4:5' })).not.toThrow()
  expect(() => validateKlingOutput({ duration: 5, width: 560, height: 700, hasAudio: false }, { duration: 5, hasAudio: false, ratio: '4:5' })).toThrow(/720p|720 pixels/i)
  expect(() => validateKlingOutput({ duration: 5, width: 856, height: 1072, hasAudio: true }, { duration: 5, hasAudio: false, ratio: '4:5' })).toThrow(/native audio|silent/i)
  expect(() => validateKlingOutput({ duration: 5, width: 856, height: 1072, hasAudio: false }, { duration: 5, hasAudio: true, ratio: '4:5' })).toThrow(/no audio track/i)
 })
 it('persists current project duration and sends one silent motion plus one lip-sync task across duplicate clicks/polls', async () => {
  const f = await fixture(), calls = transport(), input = { ...videoInput(f), motionPrompt:'Creator holds the product steady and blinks naturally.', negativePrompt:'hand distortion, product warping, background flicker' }
  const [one, two] = await Promise.all([startVideo(f.store, input), startVideo(f.store, input)])
  expect(one.id).toBe(two.id); expect(one.duration).toBe(10); expect(one.resolution).toBe('720p')
  expect(calls).toHaveLength(0)
  const states = new Set<string>(['queued'])
  for (let i = 0; i < 10; i++) states.add((await concurrentTick(f, one.id)).status)
  const done = await f.repo.get<VideoJob>('video_jobs', one.id)
  expect(states).toEqual(new Set(['queued', 'generating_motion', 'motion_ready', 'lip_syncing', 'saving_video', 'completed']))
  expect(done.status).toBe('completed')
  expect(done.motionTaskId).toBe('motion-10'); expect(done.lipTaskId).toBe('lip-10')
  expect(done.finalUrl).toBe('/api/video/' + one.id + '/final')
  expect(f.MEDIA.objects.has(done.motionKey!)).toBe(true); expect(f.MEDIA.objects.has(done.finalKey!)).toBe(true)
  expect(f.MEDIA.objects.get(f.voice.audioKey!)!.bytes).toEqual(new Uint8Array(readFileSync('tests/fixtures/phase2-voice.mp3')))
  const posts = calls.filter(v => v.method === 'POST')
  expect(posts.find(v => v.url === 'https://api.openai.com/v1/responses')).toBeUndefined()
  expect(posts.filter(v => v.url.endsWith('/image2video'))).toHaveLength(1)
  expect(posts.find(v => v.url.endsWith('/image2video'))!.body).toMatchObject({
   duration: '10', mode: 'pro', cfg_scale: 0.45, sound: 'off', image: 'iVBORw==',
   prompt: 'Creator holds the product steady and blinks naturally.',
   negative_prompt: 'hand distortion, product warping, background flicker',
  })
  expect(done.motionPrompt).toBe(input.motionPrompt); expect(done.negativePrompt).toBe(input.negativePrompt)
  expect(done.motionPromptPlan).toEqual({ prompt:input.motionPrompt,negative_prompt:input.negativePrompt,cfg_scale:0.45,mode:'pro' })
  expect(posts.filter(v => v.url.endsWith('/advanced-lip-sync'))).toHaveLength(1)
  expect(posts.find(v => v.url.endsWith('/advanced-lip-sync'))!.body.face_choose[0]).toMatchObject({
   sound_file: bytesBase64(attenuateMp3Gain(new Uint8Array(readFileSync('tests/fixtures/phase2-voice.mp3')))), sound_volume: 1, original_audio_volume: 0, sound_start_time: 0, sound_end_time: 9650,
  })
  const postCount = posts.length
  await concurrentTick(f, one.id); await concurrentTick(f, one.id)
  expect(calls.filter(v => v.method === 'POST')).toHaveLength(postCount)
  const state = await phase2State(f.store, f.projectId)
  expect(state).toMatchObject({ projectDuration: 10, projectLanguage: 'en' })
  const headers = { 'Cf-Access-Jwt-Assertion': 'alice' }
  const playable = await handle(new Request('https://studio.example.com' + done.finalUrl, { headers }), f.env)
  expect(playable.status).toBe(200); expect(playable.headers.get('content-type')).toBe('video/mp4')
  expect((await playable.arrayBuffer()).byteLength).toBe(readFileSync('tests/fixtures/video10-final.mp4').length)
  const range = await handle(new Request('https://studio.example.com' + done.finalUrl, { headers: { ...headers, Range: 'bytes=0-99' } }), f.env)
  expect(range.status).toBe(206); expect((await range.arrayBuffer()).byteLength).toBe(100)
  const download = await handle(new Request('https://studio.example.com' + done.finalUrl + '?download', { headers }), f.env)
  expect(download.headers.get('content-disposition')).toContain('.mp4')
  const denied = await handle(new Request('https://studio.example.com' + done.finalUrl, { headers: { 'Cf-Access-Jwt-Assertion': 'bob' } }), f.env)
  expect(denied.status).toBe(404)
 })
 it.each(['motion', 'lip'] as const)('does not retry an interrupted %s paid submission on later polls', async fail => {
  const f = await fixture(), calls = transport(fail), job = await startVideo(f.store, videoInput(f))
  for (let i = 0; i < 10; i++) await concurrentTick(f, job.id)
  const done = await f.repo.get<VideoJob>('video_jobs', job.id)
  expect(done.status).toBe('failed'); expect(done.finalUrl).toBeUndefined(); expect(done.finalKey).toBeUndefined()
  expect(calls.filter(v => v.method === 'POST' && v.url.endsWith(fail === 'motion' ? '/image2video' : '/advanced-lip-sync'))).toHaveLength(1)
 })
 it('uses defaults when old clients omit the editable prompt pair', async () => {
  const f = await fixture()
  const job = await startVideo(f.store,{projectId:f.projectId,imageGenerationId:f.imageId,voiceoverGenerationId:f.voice.id,route:'legacy_lipsync'})
  expect(job.motionPrompt).toBe(DEFAULT_MOTION_DIRECTION_PROMPT)
  expect(job.negativePrompt).toBe(DEFAULT_MOTION_NEGATIVE_PROMPT)
  expect(job.motionPromptPlan).toEqual({prompt:DEFAULT_MOTION_DIRECTION_PROMPT,negative_prompt:DEFAULT_MOTION_NEGATIVE_PROMPT,cfg_scale:0.45,mode:'pro'})
 })
 it('resumes a failed validation from the saved Kling motion without submitting a second motion task', async () => {
  const f = await fixture(), calls = transport(), input = videoInput(f)
  const original = await startVideo(f.store, input)
  await advancePhase2(f.store, 'video', original.id)
  const beforeRecovery = await f.repo.get<VideoJob>('video_jobs', original.id)
  expect(beforeRecovery.motionTaskId).toBe('motion-10')
  const motionKey = f.owner + '/projects/' + f.projectId + '/video/motion/' + original.id + '.mp4'
  await f.MEDIA.put(motionKey, readFileSync('tests/fixtures/video10-motion.mp4'), { httpMetadata: { contentType: 'video/mp4' } })
  const failed: VideoJob = { ...beforeRecovery, status: 'failed', error: VIDEO_OUTPUT_VALIDATION_ERROR, motionKey, revision: beforeRecovery.revision + 1 }
  expect(await f.repo.compareAndSwap('video_jobs', beforeRecovery, failed)).toBe(true)

  const [continued, duplicate] = await Promise.all([
   startVideo(f.store, { ...input, requestId: 'explicit-continue-1' }),
   startVideo(f.store, { ...input, requestId: 'explicit-continue-2' }),
  ])
  expect(continued.id).toBe(original.id); expect(duplicate.id).toBe(original.id)
  expect(continued.status).toBe('generating_motion')
  for (let i = 0; i < 10; i++) await concurrentTick(f, original.id)
  const done = await f.repo.get<VideoJob>('video_jobs', original.id)
  expect(done.status).toBe('completed'); expect(done.finalKey).toBeTruthy()
  const posts = calls.filter(v => v.method === 'POST')
  expect(posts.filter(v => v.url.endsWith('/image2video'))).toHaveLength(1)
  expect(posts.filter(v => v.url.endsWith('/advanced-lip-sync'))).toHaveLength(1)
 })
 it('retries only voice sync after Kling rejects encoder padding, reusing motion and face data', async () => {
  const f = await fixture(), calls = transport(), input = videoInput(f)
  const original = await startVideo(f.store, input)
  const initial = await f.repo.get<VideoJob>('video_jobs', original.id)
  const motionKey = f.owner + '/projects/' + f.projectId + '/video/motion/' + original.id + '.mp4'
  await f.MEDIA.put(motionKey, readFileSync('tests/fixtures/video10-motion.mp4'), { httpMetadata: { contentType: 'video/mp4' } })
  const failed: VideoJob = { ...initial, status: 'failed', error: 'Kling could not complete this task: The sound_end_time must not exceed the total audio duration', motionAttemptedAt: '2026-10-26T00:00:00.000Z', motionTaskId: 'motion-10', motionVideoId: 'motion-10-video', motionKey, faceAttemptedAt: '2026-10-26T00:01:00.000Z', faceSessionId: 'face-10', faceId: '0', lipAttemptedAt: '2026-10-26T00:02:00.000Z', lipTaskId: 'lip-10-failed', revision: initial.revision + 1 }
  expect(await f.repo.compareAndSwap('video_jobs', initial, failed)).toBe(true)
  const [retry, duplicate] = await Promise.all([
   startVideo(f.store, { ...input, requestId: 'explicit-lip-retry-1' }),
   startVideo(f.store, { ...input, requestId: 'explicit-lip-retry-2' }),
  ])
  expect(retry.id).not.toBe(original.id); expect(retry.id).toBe(duplicate.id); expect(retry.status).toBe('motion_ready')
  expect(retry.motionTaskId).toBe('motion-10'); expect(retry.faceSessionId).toBe('face-10')
  expect(calls).toHaveLength(0)
  await advancePhase2(f.store, 'video', retry.id)
  const body = calls.find(v => v.url.endsWith('/advanced-lip-sync'))?.body
  expect(body.face_choose[0].sound_end_time).toBe(9650)
  for (let i = 0; i < 8; i++) await concurrentTick(f, retry.id)
  const done = await f.repo.get<VideoJob>('video_jobs', retry.id)
  expect(done.status).toBe('completed'); expect(done.finalKey).toBeTruthy()
  expect(calls.filter(v => v.method === 'POST' && v.url.endsWith('/image2video'))).toHaveLength(0)
  expect(calls.filter(v => v.method === 'POST' && v.url.endsWith('/identify-face'))).toHaveLength(0)
  expect(calls.filter(v => v.method === 'POST' && v.url.endsWith('/advanced-lip-sync'))).toHaveLength(1)
 })
 it('uses the measured voice length instead of rejecting a shorter-than-brief voice', async () => {
  const f = await fixture(), outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('No provider call allowed'))
  f.db.run("UPDATE voiceover_generations SET value=json_set(json_set(value,'$.durationSeconds',6),'$.wordTimestamps[0].end',6) WHERE id=?", [f.voice.id])
  const job=await startVideo(f.store,videoInput(f))
  expect(job.duration).toBe(6);expect(outbound).not.toHaveBeenCalled()
 })
 it('rejects manual lengths that would cut off the saved voice before any outbound call',async()=>{
  const f=await fixture(),outbound=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('No provider call allowed'))
  await expect(startVideo(f.store,{...videoInput(f),duration:5})).rejects.toThrow(/at least 10 seconds/i)
  expect(outbound).not.toHaveBeenCalled()
 })
})

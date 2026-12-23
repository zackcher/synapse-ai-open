import { z } from 'zod'
import type { UgcProject, UgcScene } from '../shared/ugc'
import { creativeWorkflow } from './creative-agents'
import { PRESENTERS } from '../shared/ugc'
import { imageRequest, textRequest, safeError } from './providers'
import type { SettingsStore } from './settings'

const scenePlan = z.object({ scenes: z.array(z.object({ title: z.string().min(1).max(80), narration: z.string().min(1).max(180), visualPrompt: z.string().min(1).max(800) })).length(3) })
const sceneJsonSchema = { type: 'object', additionalProperties: false, required: ['scenes'], properties: { scenes: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'object', additionalProperties: false, required: ['title', 'narration', 'visualPrompt'], properties: { title: { type: 'string' }, narration: { type: 'string' }, visualPrompt: { type: 'string' } } } } } }

export function confirmedContext(project: UgcProject) {
  if (!project.factsConfirmed || !project.productImageId || !project.productName.trim() || !project.cta.trim()) throw new Error('Upload a product photo and confirm the product facts and call to action first.')
  return { creativeBrief: creativeWorkflow(project).brief, product: project.productName, facts: project.facts.filter(Boolean), price: project.price, offer: project.offer, cta: project.cta, language: project.language, style: project.style, presenter: PRESENTERS.find(p => p.id === project.presenterId)!.description }
}

export async function planScript(project: UgcProject, settings: SettingsStore, modelId: string): Promise<UgcScene[]> {
  const facts = confirmedContext(project)
  const config = settings.config().text
  const model = config.models.find(m => m.id === modelId)
  if (!model) throw new Error('Configure the selected script model in Settings first.')
  const result = await textRequest(config, settings.key('text'), model,
    'Create exactly three five-second scenes for a vertical ecommerce UGC ad. Return the JSON schema only. Use exclusively the supplied confirmed facts, price, offer and CTA. No invented product claims. Each narration should be short enough to speak naturally within 5 seconds, at most about 12 words. Do not put text in the visual prompt; accurate overlays are added during rendering. The presenter is fictional. Match the requested language.',
    [{ role: 'user', text: JSON.stringify(facts) }], { schema: sceneJsonSchema })
  let parsed: z.infer<typeof scenePlan>
  try { parsed = scenePlan.parse(JSON.parse(result.text)) } catch { throw new Error('The script model did not return a valid three-scene plan. No video task was started.') }
  const overlays = [project.productName, [project.facts.find(Boolean), project.price].filter(Boolean).join(' · '), [project.offer, project.cta].filter(Boolean).join(' · ')]
  return parsed.scenes.map((scene, index) => ({ ...scene, index, start: index * 5, duration: 5 as const, overlay: overlays[index],
    referenceAssetId: null, clipPath: null, transcript: null, status: 'draft' as const, error: null, providerTaskId: null, fingerprint: null }))
}

export async function presenterImage(project: UgcProject, settings: SettingsStore) {
  const presenter = PRESENTERS.find(p => p.id === project.presenterId)!
  return imageRequest(settings.config().image, settings.key('image'), `${presenter.prompt} Portrait reference for a 9:16 ecommerce video. Single adult, simple background, no branding, no words, no product.`, { size: '1024x1536', quality: 'medium', format: 'png' }, [])
}

export async function sceneImage(project: UgcProject, scene: UgcScene, product: { bytes: Buffer; mime: string }, presenter: { bytes: Buffer; mime: string }, settings: SettingsStore) {
  const prompt = `Create a photorealistic vertical first-frame reference for a short ecommerce video. Keep the supplied product packaging, logo, shape and color unchanged. The second reference is the selected synthetic presenter; preserve that same fictional person's appearance. ${scene.visualPrompt}. Ad style: ${project.style}. Art director guidance: ${creativeWorkflow(project).brief.composition}. No legible text, subtitles, prices or slogans in the image; exact text will be overlaid later.`
  return imageRequest(settings.config().image, settings.key('image'), prompt, { size: '1024x1536', quality: 'medium', format: 'png' }, [
    { ...product, name: 'product.png' }, { ...presenter, name: 'presenter.png' }
  ])
}

export type SeedanceTask = { id: string; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'expired'; content?: { video_url?: string }; error?: { message?: string } | null; duration?: number; ratio?: string; generate_audio?: boolean }
const taskSchema = z.object({ id: z.string().min(1).max(150), status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'expired']), content: z.object({ video_url: z.string().url().optional() }).optional(), error: z.object({ message: z.string().optional() }).nullable().optional(), duration: z.number().optional(), ratio: z.string().optional(), generate_audio: z.boolean().optional() })
export const seedanceRoute = '/api/v1/contents/generations/tasks'

export function seedanceBase(raw: string) {
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !(/^\/internal\/provider\/video\/?$/.test(url.pathname) || url.pathname === '/')) throw new Error('Use a bare HTTPS Seedance LAS origin in the server environment.')
  return url.origin + url.pathname.replace(/\/$/, '')
}
export async function submitSeedance(base: string, key: string, model: string, prompt: string, png: Buffer, fetcher: typeof fetch = fetch): Promise<string> {
  const content = [
    { type: 'text', text: prompt },
    { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` }, role: 'reference_image' }
  ]
  const response = await fetcher(seedanceBase(base) + seedanceRoute, { method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model, content, ratio: '9:16', duration: 5, resolution: '720p', generate_audio: true, watermark: false }), signal: AbortSignal.timeout(60000) })
  if (!response.ok) throw new Error(`Seedance submission failed (${response.status}). ${safeError(new Error(await response.text()), [key])}`)
  const id = (await response.json() as { id?: unknown }).id
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{3,150}$/.test(id)) throw new Error('Seedance returned no usable task ID. Review provider history before retrying.')
  return id
}
export async function retrieveSeedance(base: string, key: string, taskId: string, fetcher: typeof fetch = fetch): Promise<SeedanceTask> {
  if (!/^[A-Za-z0-9_-]{3,150}$/.test(taskId)) throw new Error('Invalid Seedance task ID.')
  const response = await fetcher(seedanceBase(base) + seedanceRoute + '/' + taskId, { redirect: 'error', headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error(`Seedance status request failed (${response.status}).`)
  const task = taskSchema.parse(await response.json())
  if (task.id !== taskId) throw new Error('Seedance returned a different task ID.')
  return task
}

export async function transcribeClip(base: string, key: string, model: string, bytes: Buffer, language: UgcProject['language'], fetcher: typeof fetch = fetch) {
  const form = new FormData()
  form.set('model', model)
  form.set('response_format', 'verbose_json')
  form.append('timestamp_granularities[]', 'word')
  form.set('language', { English: 'en', French: 'fr', Arabic: 'ar', Spanish: 'es' }[language])
  form.set('file', new Blob([new Uint8Array(bytes)], { type: 'video/mp4' }), 'clip.mp4')
  const response = await fetcher(base.replace(/\/+$/, '') + '/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(120000) })
  if (!response.ok) throw new Error(`Transcription failed (${response.status}). No captions were accepted.`)
  const payload = await response.json() as { text?: unknown; words?: {word:string;start:number;end:number}[] }
  if (typeof payload.text !== 'string' || !payload.text.trim()) throw new Error('No speech was detected in the generated clip.')
  if (!payload.words?.length || payload.words.some(w => !w.word || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end <= w.start)) throw new Error('Transcription returned no verified word timings. Configure a timestamp-capable transcription model.')
  return { text: payload.text.trim(), captions: payload.words.map(w=>({text:w.word,start:w.start,end:w.end})) }
}

export function speechMatches(script: string, transcript: string) {
  const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim()
  return normalize(script) === normalize(transcript)
}

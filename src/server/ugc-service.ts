import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { UgcJob, UgcProject, UgcScene, UgcSnapshot } from '../shared/ugc'
import { blankUgc, PRESENTERS } from '../shared/ugc'
import { Store, now } from './store'
import { SettingsStore } from './settings'
import { persistImage } from './files'
import { confirmedContext, planScript, presenterImage, sceneImage, submitSeedance, retrieveSeedance, speechMatches, transcribeClip } from './ugc-providers'
import { hashContent, probeMedia, renderUgc } from './ugc-render'
import { creativeWorkflow } from './creative-agents'
import { createSample } from './ugc-sample'
import { safeError } from './providers'

const draftSchema = z.object({ productImageId: z.string().uuid().nullable(), productName: z.string().trim().max(120), facts: z.array(z.string().trim().max(300)).max(8), price: z.string().trim().max(80), offer: z.string().trim().max(200), cta: z.string().trim().max(160), presenterId: z.enum(['mira', 'noah', 'aya']), style: z.enum(['Product spotlight', 'Problem → solution', 'Everyday routine']), language: z.enum(['English', 'French', 'Arabic', 'Spanish']) })
const scenePatch = z.object({ title: z.string().trim().min(1).max(80), narration: z.string().trim().min(1).max(180), visualPrompt: z.string().trim().min(1).max(800) })
const terminal = new Set<UgcJob['status']>(['ready', 'failed', 'needs_review'])

function videoHost(url: string) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || !['volces.com', 'bytepluses.com'].some(root => parsed.hostname === root || parsed.hostname.endsWith('.' + root))) throw new Error('Seedance returned an untrusted video URL.')
  return parsed.href
}
async function fetchClip(url: string) {
  const response = await fetch(videoHost(url), { redirect: 'error', signal: AbortSignal.timeout(120000) })
  if (!response.ok || !response.body) throw new Error(`Could not retrieve the completed Seedance clip (${response.status}).`)
  const pieces: Buffer[] = []; let size = 0
  const reader = response.body.getReader()
  while (true) {
    const { value: piece, done } = await reader.read()
    if (done) break
    size += piece.length
    if (size > 60 * 1024 * 1024) throw new Error('Generated clip exceeds the 60 MB safety limit.')
    pieces.push(Buffer.from(piece))
  }
  return Buffer.concat(pieces)
}

export class UgcService {
  private active = new Set<string>()
  private scriptActive = new Set<string>()
  constructor(private store: Store, private settings: SettingsStore, private env: Record<string, string | undefined>) {
    for (const job of store.all('ugcJobs').filter(j => j.status === 'running')) {
      store.put('ugcJobs', { ...job, status: 'needs_review', stage: 'Interrupted; inspect the saved provider task IDs before resuming.', updatedAt: now(), error: 'The server stopped during generation. No task was submitted again automatically.' })
    }
  }
  private requireProject(projectId: string) { this.store.require('projects', projectId) }
  private project(projectId: string) { this.requireProject(projectId); return this.store.get('ugc', projectId) ?? blankUgc(projectId) }
  private latestJob(projectId: string) { return this.store.all('ugcJobs').filter(j => j.projectId === projectId).at(-1) ?? null }
  private model(name: 'SCRIPT' | 'IMAGE' | 'VIDEO' | 'TRANSCRIBE') {
    const defaults = { SCRIPT: this.settings.config().text.models[0].id, IMAGE: this.settings.config().image.model, VIDEO: 'dreamina-seedance-2-0-260128', TRANSCRIBE: 'whisper-1' }
    return this.env[`SYNAPSE_${name}_MODEL`] || defaults[name]
  }
  private videoBase() { return this.env.SYNAPSE_VIDEO_BASE_URL || 'https://operator.las.ap-southeast-1.bytepluses.com/' }
  private videoKey() {
    if (this.env.SYNAPSE_ENABLE_GENERATION !== 'true') throw new Error('Generation is disabled. Configure the server and an approved test budget before enabling live requests.')
    if (!this.env.SYNAPSE_VIDEO_KEY) throw new Error('Configure SYNAPSE_VIDEO_KEY on the server.')
    return this.env.SYNAPSE_VIDEO_KEY
  }
  get(projectId: string): UgcSnapshot {
    const publicSettings = this.settings.public()
    const project = this.project(projectId)
    return { project: { ...project, creative: creativeWorkflow(project, !!project.videoPath && this.latestJob(projectId)?.status === 'ready') }, job: this.latestJob(projectId), generationEnabled: publicSettings.generationEnabled,
      hasTextKey: publicSettings.keys.text, hasImageKey: publicSettings.keys.image || (publicSettings.keys.text && this.settings.config().image.reuseTextKey), hasVideoKey: !!this.env.SYNAPSE_VIDEO_KEY,
      models: { script: this.model('SCRIPT'), image: this.model('IMAGE'), video: this.model('VIDEO') } }
  }
  update(projectId: string, raw: unknown) {
    if (this.active.has(projectId) || this.scriptActive.has(projectId)) throw new Error('Wait for the current request before changing the video brief.')
    const patch = draftSchema.parse(raw)
    if (patch.productImageId) {
      this.store.assertAssets(projectId, [patch.productImageId])
      if (this.store.require('assets', patch.productImageId).kind !== 'image') throw new Error('Select an image file for the product.')
    }
    const current = this.project(projectId)
    const productFields = ['productImageId', 'productName', 'facts', 'price', 'offer', 'cta'] as const
    const productChanged = productFields.some(k => JSON.stringify(current[k]) !== JSON.stringify(patch[k]))
    const configChanged = current.presenterId !== patch.presenterId || current.style !== patch.style || current.language !== patch.language
    const changed = productChanged || configChanged
    const next: UgcProject = { ...current, ...patch, factsConfirmed: productChanged ? false : current.factsConfirmed,
      scenes: changed ? [] : current.scenes, videoPath: changed ? null : current.videoPath, videoFingerprint: changed ? null : current.videoFingerprint,
      presenterAssetId: patch.presenterId !== current.presenterId ? null : current.presenterAssetId, presenterFingerprint: patch.presenterId !== current.presenterId ? null : current.presenterFingerprint,
      step: productChanged ? 'Product' : configChanged ? 'Configure' : current.step, updatedAt: now() }
    next.creative = creativeWorkflow(next)
    this.store.put('ugc', next)
    return next
  }
  confirm(projectId: string) {
    const current = this.project(projectId)
    if (!current.productImageId || !current.productName.trim() || !current.price.trim() || !current.offer.trim() || !current.cta.trim() || !current.facts.some(Boolean)) throw new Error('A product photo, name, fact, price, offer and CTA are required.')
    const next: UgcProject = { ...current, factsConfirmed: true, step: 'Configure', updatedAt: now() }
    next.creative = creativeWorkflow(next)
    this.store.put('ugc', next); return next
  }
  configure(projectId: string) {
    const current = this.project(projectId)
    confirmedContext(current)
    const next: UgcProject = { ...current, step: 'Generate', updatedAt: now() }
    this.store.put('ugc', next); return next
  }
  manualScript(projectId:string) {
    if(this.active.has(projectId)||this.scriptActive.has(projectId))throw new Error('Wait for the current job.')
    const current=this.project(projectId);confirmedContext(current)
    if(current.scenes.length)return current
    const lines=[current.productName,current.facts.find(Boolean)||current.productName,[current.offer,current.cta].join('. ')]
    const scenes=lines.map((line,index)=>({index,start:index*5,duration:5 as const,title:['Introduce','Demonstrate','Make the offer'][index],narration:line,visualPrompt:'Show the product clearly with the selected fictional presenter in natural light.',overlay:line,referenceAssetId:null,clipPath:null,transcript:null,status:'draft' as const,error:null,providerTaskId:null,fingerprint:null}))
    const next={...current,scenes,step:'Configure' as const,updatedAt:now()};this.store.put('ugc',next);return next
  }
  async script(projectId: string) {
    if (this.scriptActive.has(projectId) || this.active.has(projectId)) throw new Error('A generation request is already running for this project.')
    const current = this.project(projectId)
    confirmedContext(current)
    const key = this.settings.key('text'); void key // fail before any state change if disabled/unconfigured
    this.scriptActive.add(projectId)
    try {
      const scenes = await planScript(current, this.settings, this.model('SCRIPT'))
      const next: UgcProject = { ...current, scenes, step: 'Configure', videoPath: null, videoFingerprint: null, updatedAt: now() }
      this.store.put('ugc', next); return next
    } finally { this.scriptActive.delete(projectId) }
  }
  editScene(projectId: string, index: number, raw: unknown) {
    if (this.active.has(projectId)) throw new Error('Wait for generation to finish before editing scenes.')
    const patch = scenePatch.parse(raw)
    const current = this.project(projectId)
    if (index < 0 || index > 2 || current.scenes.length !== 3) throw new Error('Create a script before editing scenes.')
    const scenes = current.scenes.map((scene, i): UgcScene => i === index ? { ...scene, ...patch, referenceAssetId: null, clipPath: null, transcript: null, captions: undefined, providerTaskId: null, fingerprint: null, status: 'draft', error: null } : scene)
    const next = { ...current, scenes, videoPath: null, videoFingerprint: null, step: 'Generate' as const, updatedAt: now() }
    this.store.put('ugc', next); return next
  }
  async sample() { return createSample(this.store) }
  private saveJob(job: UgcJob, patch: Partial<UgcJob>) {
    const next = { ...job, ...patch, updatedAt: now() }
    this.store.put('ugcJobs', next); return next
  }
  private saveScene(project: UgcProject, index: number, patch: Partial<UgcScene>) {
    const next = { ...project, scenes: project.scenes.map((scene, i) => i === index ? { ...scene, ...patch } : scene), updatedAt: now() }
    this.store.put('ugc', next); return next
  }
  start(projectId: string, sceneIndex: number | null = null) {
    const current = this.project(projectId)
    confirmedContext(current)
    if (current.scenes.length !== 3) throw new Error('Create and review the three-scene script first.')
    if (this.active.has(projectId) || this.scriptActive.has(projectId) || this.latestJob(projectId)?.status === 'running') throw new Error('A video job is already running for this project.')
    if (sceneIndex !== null && (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex > 2)) throw new Error('Invalid scene number.')
    this.settings.key('text'); this.settings.key('image'); this.videoKey()
    const job: UgcJob = { id: randomUUID(), projectId, status: 'running', stage: 'Preparing scene references', error: null, sceneIndex, startedAt: now(), updatedAt: now(), finishedAt: null }
    if (sceneIndex !== null) this.saveScene(current, sceneIndex, { clipPath: null, transcript: null, providerTaskId: null, fingerprint: null, status: 'draft', error: null })
    this.store.put('ugcJobs', job)
    this.active.add(projectId)
    void this.run(job).finally(() => this.active.delete(projectId))
    return job
  }
  private async run(initialJob: UgcJob) {
    let job = initialJob
    try {
      let project = this.project(job.projectId)
      const product = this.store.require('assets', project.productImageId!)
      const presenterFingerprint = hashContent({ presenter: project.presenterId, imageModel: this.model('IMAGE') })
      if (!project.presenterAssetId || project.presenterFingerprint !== presenterFingerprint) {
        job = this.saveJob(job, { stage: 'Creating presenter reference' })
        const bytes = await presenterImage(project, this.settings)
        const asset = persistImage(this.store, project.id, bytes, 'synthetic-presenter.png')
        project = { ...project, presenterAssetId: asset.id, presenterFingerprint, updatedAt: now() }; this.store.put('ugc', project)
      }
      const presenter = this.store.require('assets', project.presenterAssetId!)
      const productInput = { bytes: readFileSync(this.store.assetPath(product.id)), mime: product.mime }
      const presenterInput = { bytes: readFileSync(this.store.assetPath(presenter.id)), mime: presenter.mime }
      for (const index of job.sceneIndex === null ? [0, 1, 2] : [job.sceneIndex]) {
        project = this.project(job.projectId)
        let scene = project.scenes[index]
        const fingerprint = hashContent({ productImageId: product.id, presenterAssetId: presenter.id, style: project.style, language: project.language, scene: [scene.narration, scene.visualPrompt, scene.overlay], models: [this.model('IMAGE'), this.model('VIDEO'), this.model('TRANSCRIBE')] })
        if (scene.status === 'ready' && scene.fingerprint === fingerprint && scene.clipPath) continue
        job = this.saveJob(job, { stage: `Creating reference for scene ${index + 1}` })
        project = this.saveScene(project, index, { status: 'reference', error: null, clipPath: null, transcript: null, providerTaskId: null })
        const referenceBytes = await sceneImage(project, scene, productInput, presenterInput, this.settings)
        const reference = persistImage(this.store, project.id, referenceBytes, `scene-${index + 1}-reference.png`)
        project = this.saveScene(project, index, { referenceAssetId: reference.id })
        scene = project.scenes[index]
        const prompt = `Vertical ecommerce UGC. ${scene.visualPrompt}. The original synthetic presenter speaks exactly this short line in ${project.language}: "${scene.narration}". Show the supplied product unchanged. Natural synchronized spoken audio. No generated titles, prices, subtitles or text; these are added later. Five seconds.`
        job = this.saveJob(job, { stage: `Submitting scene ${index + 1} to Seedance` })
        project = this.saveScene(project, index, { status: 'queued' }) // no ID yet: a crash now needs manual provider-history review
        const taskId = await submitSeedance(this.videoBase(), this.videoKey(), this.model('VIDEO'), prompt, referenceBytes)
        project = this.saveScene(project, index, { providerTaskId: taskId, status: 'running' })
        let provider = await retrieveSeedance(this.videoBase(), this.videoKey(), taskId)
        const deadline = Date.now() + 30 * 60 * 1000
        while (provider.status === 'queued' || provider.status === 'running') {
          if (Date.now() >= deadline) throw new Error(`Scene ${index + 1} is still processing. Task ${taskId} is saved; review its status before retrying.`)
          await new Promise(resolve => setTimeout(resolve, 5000))
          provider = await retrieveSeedance(this.videoBase(), this.videoKey(), taskId)
        }
        if (provider.status !== 'succeeded' || !provider.content?.video_url) throw new Error(`Seedance scene ${index + 1} ${provider.status}: ${safeError(new Error(provider.error?.message || 'No clip returned.'), [this.videoKey()])}`)
        if (provider.ratio && provider.ratio !== '9:16') throw new Error(`Scene ${index + 1} returned ${provider.ratio} instead of 9:16.`)
        if (provider.generate_audio === false) throw new Error(`Scene ${index + 1} returned silent video.`)
        job = this.saveJob(job, { stage: `Checking scene ${index + 1} audio and captions` })
        const bytes = await fetchClip(provider.content.video_url)
        const folder = join(this.store.root, 'ugc-media', job.id); mkdirSync(folder, { recursive: true })
        const clipPath = join(folder, `scene-${index + 1}.mp4`); writeFileSync(clipPath, bytes)
        const media = await probeMedia(clipPath)
        if (!media.video || !media.audio || media.duration < 4.8) throw new Error(`Scene ${index + 1} does not have five seconds of video and audio.`)
        const transcript = await transcribeClip(this.settings.config().text.baseUrl, this.settings.key('text'), this.model('TRANSCRIBE'), bytes, project.language)
        if (!speechMatches(scene.narration, transcript.text)) throw new Error(`Scene ${index + 1} speech differs from the approved script. Expected: "${scene.narration}". Heard: "${transcript.text}". Regenerate or edit the scene before assembly.`)
        project = this.saveScene(project, index, { clipPath, transcript: transcript.text, captions: transcript.captions, status: 'ready', fingerprint, error: null })
      }
      project = this.project(job.projectId)
      const videoFingerprint = hashContent(project.scenes.map(s => [s.fingerprint, s.clipPath, s.overlay, s.transcript]))
      if (!project.videoPath || project.videoFingerprint !== videoFingerprint) {
        job = this.saveJob(job, { stage: 'Rendering 15-second MP4 with verified captions' })
        const videoPath = await renderUgc(this.store.root, job.id, project.scenes, creativeWorkflow(project).brief)
        project = { ...project, videoPath, videoFingerprint, step: 'Review', updatedAt: now() }; project.creative = creativeWorkflow(project, true); this.store.put('ugc', project)
      }
      this.saveJob(job, { status: 'ready', stage: 'MP4 verified and ready to review', error: null, finishedAt: now() })
    } catch (error) {
      const message = safeError(error, [this.env.SYNAPSE_TEXT_KEY || '', this.env.SYNAPSE_IMAGE_KEY || '', this.env.SYNAPSE_VIDEO_KEY || ''])
      this.saveJob(job, { status: 'failed', stage: 'Generation stopped', error: message, finishedAt: now() })
      const project = this.project(job.projectId)
      const active = project.scenes.findIndex(s => ['reference', 'queued', 'running'].includes(s.status))
      if (active >= 0) this.saveScene(project, active, { status: 'failed', error: message })
    }
  }
  media(projectId: string, sceneIndex: number | null) {
    const project = this.project(projectId)
    if (sceneIndex === null) {
      if (!project.videoPath || this.latestJob(projectId)?.status !== 'ready') throw new Error('No verified MP4 is available.')
      return readFileSync(project.videoPath)
    }
    if (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex > 2 || project.scenes[sceneIndex]?.status !== 'ready' || !project.scenes[sceneIndex]?.clipPath) throw new Error('No verified scene clip is available.')
    return readFileSync(project.scenes[sceneIndex].clipPath!)
  }
}

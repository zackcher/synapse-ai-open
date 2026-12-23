import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { Store, id, now } from './store'
import { SettingsStore } from './settings'
import { Executor } from './executor'
import { criterion, mode, recordId, safeFilename, taskPatch, tool, validateMode } from './validation'
import { importBytes } from './files'
import { discoverModels, imageData, safeError } from './providers'
import { exportOutput } from './export'
import { reweight } from './decisions'
import type { CommandMap, Output, Project, Session, Task } from '../shared/types'
import { ImageService } from './image-service'
import { UgcService } from './ugc-service'


export function createCommands(store: Store, settings: SettingsStore, env: Record<string, string | undefined> = process.env) {
const executor = new Executor(store, settings)
const ugc = new UgcService(store, settings, env)
const images = new ImageService(store, settings, env)
function assertIdle(taskId: string) { if (executor.busy(taskId)) throw new Error('Wait for this request to finish, or cancel it before changing task context.') }
function makeVersion(original: Output, patch: Partial<Output>) {
  assertIdle(original.taskId)
  return store.saveOutput({ ...original, id: id(), parentId: original.id, createdAt: now(), ...patch })
}
async function handle(command: keyof CommandMap, args: unknown): Promise<unknown> {
  if (command === 'image.state') return images.state()
  if (command === 'image.start') return images.start(args)
  if (command === 'asset.download') {
    const {id: assetId}=z.object({id:recordId}).parse(args);const asset=store.require('assets',assetId)
    return {filename:asset.name,base64:readFileSync(store.assetPath(assetId)).toString('base64')}
  }
  if (command === 'image.useInVideo') {
    const {assetId}=z.object({assetId:recordId}).parse(args);const asset=store.require('assets',assetId)
    if(asset.kind!=='image')throw new Error('Choose an image for the video.')
    const p:Project={id:id(),name:'Video · '+asset.name.slice(0,60),goal:'',instructions:'',referenceIds:[],createdAt:now(),updatedAt:now()}
    store.put('projects',p)
    const {persistImage}=await import('./files');const copy=persistImage(store,p.id,readFileSync(store.assetPath(asset.id)),asset.name)
    const draft=ugc.get(p.id).project;ugc.update(p.id,{...draft,productImageId:copy.id})
    return p
  }
  if (command === 'ugc.manualScript') return ugc.manualScript(z.object({projectId:recordId}).parse(args).projectId)
  if(env.USE_MOCK_ETAPE_2!=='false'&&(command.startsWith('ugc.')&&command!=='ugc.get'))throw new Error('Coming Soon: Étape 2 providers and rendering are disabled while USE_MOCK_ETAPE_2=true.')
  if (command === 'ugc.sample') return ugc.sample()
  if (command === 'ugc.get') return ugc.get(z.object({ projectId: recordId }).parse(args).projectId)
  if (command === 'ugc.update') { const a = z.object({ projectId: recordId, draft: z.unknown() }).parse(args); return ugc.update(a.projectId, a.draft) }
  if (command === 'ugc.confirm') return ugc.confirm(z.object({ projectId: recordId }).parse(args).projectId)
  if (command === 'ugc.configure') return ugc.configure(z.object({ projectId: recordId }).parse(args).projectId)
  if (command === 'ugc.script') return ugc.script(z.object({ projectId: recordId }).parse(args).projectId)
  if (command === 'ugc.scene.update') { const a = z.object({ projectId: recordId, index: z.number().int(), patch: z.unknown() }).parse(args); return ugc.editScene(a.projectId, a.index, a.patch) }
  if (command === 'ugc.start') { const a = z.object({ projectId: recordId, sceneIndex: z.number().int().optional() }).parse(args); return ugc.start(a.projectId, a.sceneIndex ?? null) }
  switch (command) {
    case 'snapshot': return { projects: store.all('projects'), tasks: store.all('tasks'), assets: store.all('assets'), outputs: store.all('outputs'), runs: store.all('runs'), settings: settings.public(), session: store.session(), dataPath: store.root }
    case 'project.create': {
      const a = z.object({ name: z.string().trim().min(1).max(150), goal: z.string().max(20000).optional() }).parse(args)
      const p: Project = { id: id(), name: a.name, goal: a.goal ?? '', instructions: '', referenceIds: [], createdAt: now(), updatedAt: now() }
      return store.put('projects', p)
    }
    case 'project.update': {
      const a = z.object({ id: recordId, name: z.string().trim().min(1).max(150), goal: z.string().max(20000), instructions: z.string().max(50000), referenceIds: z.array(recordId).max(30) }).parse(args)
      const p = store.require('projects', a.id)
      if (store.all('tasks').some(t => t.projectId === p.id && executor.busy(t.id))) throw new Error('Wait for this project’s running request before editing its shared context.')
      store.assertAssets(a.id, a.referenceIds)
      return store.put('projects', { ...p, ...a, updatedAt: now() })
    }
    case 'task.create': {
      const a = z.object({ projectId: recordId, mode, tool, draft: z.string().max(200000).optional() }).parse(args)
      store.require('projects', a.projectId); validateMode(a.mode, a.tool)
      const task: Task = { ...a, id: id(), title: a.draft?.trim().slice(0, 70) || 'Untitled task', model: settings.config().text.models[0].id, draft: a.draft ?? '', attachmentIds: [], selectedOutputId: null, createdAt: now(), updatedAt: now(), image: { size: '1024x1024', quality: 'auto', format: 'png', preservation: '', useSelected: true }, decision: { options: [{ id: id(), name: '', evidence: '' }, { id: id(), name: '', evidence: '' }], criteria: [{ id: id(), name: 'Overall fit', weight: 1 }], assumptions: '' }, codeFilename: 'output.py' }
      return store.put('tasks', task)
    }
    case 'task.update': {
      const a = z.object({ id: recordId, patch: taskPatch }).parse(args)
      const task = store.require('tasks', a.id)
      if (Object.keys(a.patch).some(k => k !== 'draft')) assertIdle(a.id)
      const next = { ...task, ...a.patch, updatedAt: now() }
      validateMode(next.mode, next.tool); store.assertAssets(next.projectId, next.attachmentIds); store.selectOutput(next, next.selectedOutputId)
      return store.put('tasks', next)
    }
    case 'session.update': {
      const patch = z.object({ view: z.enum(['home', 'projects', 'library', 'history', 'settings', 'task']).optional(), projectId: recordId.nullable().optional(), taskId: recordId.nullable().optional(), homeDraft: z.string().max(200000).optional(), mode: mode.optional() }).parse(args)
      return store.setSession(patch as Partial<Session>)
    }
    case 'settings.save': {
      if (store.all('tasks').some(t => executor.busy(t.id))) throw new Error('Finish or cancel active requests before changing provider settings.')
      return settings.save(args as CommandMap['settings.save']['args'])
    }
    case 'settings.test': {
      const { provider } = z.object({ provider: z.enum(['text', 'image', 'jev']) }).parse(args)
      const models = await discoverModels(settings.config()[provider].baseUrl, settings.key(provider))
      return { models, message: `Connection authenticated; ${models.length} models listed. This does not prove inference, image, vision, or search access. Run the relevant task to verify that capability.` }
    }
    case 'assets.import': {
      const { projectId, files } = z.object({ projectId: recordId, files: z.array(z.object({ name: z.string().min(1).max(255).refine(n => !/[\\/]/.test(n), 'Use a filename, not a path.'), base64: z.string().max(28 * 1024 * 1024) })).max(30) }).parse(args)
      store.require('projects', projectId)
      const assets = []; const errors = []
      for (const file of files) {
        try { assets.push(await importBytes(store, file.name, Buffer.from(file.base64, 'base64'), projectId)) }
        catch (error) { errors.push(file.name + ': ' + safeError(error)) }
      }
      return { assets, errors }
    }
    case 'asset.preview': {
      const a = z.object({ id: recordId, projectId: recordId }).parse(args)
      store.assertAssets(a.projectId, [a.id]); const asset = store.require('assets', a.id)
      return asset.kind === 'image' ? imageData(store, asset) : asset.text ?? ''
    }
    case 'task.run': return executor.run(z.object({ taskId: recordId }).parse(args).taskId)
    case 'task.cancel': executor.cancel(z.object({ taskId: recordId }).parse(args).taskId); return
    case 'output.save': {
      const a = z.object({ id: recordId, content: z.string().max(1000000), filename: z.string().max(120).optional() }).parse(args)
      const original = store.require('outputs', a.id)
      if (original.kind === 'image' || original.kind === 'decision') throw new Error('Use image editing or decision controls for this output.')
      return makeVersion(original, { content: a.content, sources: [], filename: a.filename ? safeFilename(a.filename) : original.filename, origin: 'manual', inputSnapshot: { ...original.inputSnapshot, prompt: 'Use this manually edited content as the accepted version.' } })
    }
    case 'output.restore': {
      const original = store.require('outputs', z.object({ id: recordId }).parse(args).id)
      const restored = makeVersion(original, { origin: 'restore', inputSnapshot: { ...original.inputSnapshot, prompt: 'Restore this version as the accepted output.' } })
      if (restored.decision) store.put('tasks', { ...store.require('tasks', original.taskId), decision: restored.decision.input })
      return restored
    }
    case 'output.reweight': {
      const a = z.object({ id: recordId, criteria: z.array(criterion).min(1).max(20) }).parse(args)
      const original = store.require('outputs', a.id)
      if (!original.decision) throw new Error('Select a comparison output.')
      const decision = reweight(original.decision, a.criteria)
      const revised = makeVersion(original, { decision, content: decision.explanation, origin: 'local', inputSnapshot: { ...original.inputSnapshot, prompt: 'Recalculate weighted totals using the revised weights.' } })
      store.put('tasks', { ...store.require('tasks', original.taskId), decision: decision.input })
      return revised
    }
    case 'output.export': {
      const a = z.object({ id: recordId, format: z.enum(['native', 'json', 'csv', 'html']) }).parse(args)
      const output = store.require('outputs', a.id); const data = exportOutput(store, output, a.format)
      const filename = a.format === 'native' && output.filename ? safeFilename(output.filename) : safeFilename(output.title, 'output') + '.' + data.extension
      return { filename, base64: data.bytes.toString('base64') }
    }
    case 'project.export': {
      const { id: projectId } = z.object({ id: recordId }).parse(args)
      const project = store.require('projects', projectId)
      const assets = store.all('assets').filter(a => a.projectId === projectId).map(a => ({ ...a, base64: readFileSync(store.assetPath(a.id)).toString('base64') }))
      const archive = { format: 'synapse-project', version: 1, exportedAt: now(), project, tasks: store.all('tasks').filter(t => t.projectId === projectId), outputs: store.all('outputs').filter(o => o.projectId === projectId), runs: store.all('runs').filter(r => r.projectId === projectId), assets }
      return { filename: safeFilename(project.name) + '.synapse.json', base64: Buffer.from(JSON.stringify(archive, null, 2)).toString('base64') }
    }
    default: throw new Error('Unsupported operation.')
  }
}
return { handle, media: (projectId: string, sceneIndex: number | null) => ugc.media(projectId, sceneIndex), close: () => { executor.cancelAll(); store.close() } }
}

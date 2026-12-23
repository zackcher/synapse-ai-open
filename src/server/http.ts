import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { handleThinkerRoute } from './routes/thinker'
import { DEFAULT_IMAGE_MODEL, DEFAULT_THINKER_MODEL, parseServerEnv } from '../config/env.schema'
import { briefSchema } from '../../cloudflare/native/phase1'
import { MAX_IMAGE_BYTES } from '../../cloudflare/native/types'
import { EMPTY_PHASE1_BRIEF, type Phase1Project, type Phase1State } from '../shared/phase1'
import { requestJSON } from './providers'
import { Store, id, now } from './store'
import { SettingsStore } from './settings'
import { createCommands } from './commands'
import type { CommandMap } from '../shared/types'

const localBriefRequest = z.object({ projectId: z.string().uuid().optional(), brief: briefSchema }).strict()

function localState(store: Store): Phase1State {
  const saved = new Map(store.all('phase1_projects').map(project => [project.id, project]))
  const projects = store.all('projects').map(root => saved.get(root.id) ?? {
    id: root.id, name: root.name, createdAt: root.createdAt, updatedAt: root.updatedAt,
    brief: { ...EMPTY_PHASE1_BRIEF, goal: root.goal || EMPTY_PHASE1_BRIEF.goal }, latestThinkerId: null
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return {
    projects, generations: [], enabled: false, configured: false, maxUploadBytes: MAX_IMAGE_BYTES,
    models: { thinker: DEFAULT_THINKER_MODEL, image: DEFAULT_IMAGE_MODEL }
  }
}

function saveLocalBrief(store: Store, input: unknown): Phase1Project {
  const { projectId, brief } = localBriefRequest.parse(input)
  const referenceIds = [...brief.productIds, ...brief.referenceIds]
  if (referenceIds.length > 5 || new Set(referenceIds).size !== referenceIds.length) {
    throw new Error('Use up to five distinct product and reference images combined.')
  }
  const stamp = now()
  const root = projectId ? store.require('projects', projectId) : {
    id: id(), name: brief.productName || brief.creativeRequest.slice(0, 70) || 'New creation',
    instructions: '', createdAt: stamp
  }
  store.assertAssets(root.id, referenceIds)
  const project = { id: root.id, name: root.name, brief, latestThinkerId: null, createdAt: root.createdAt, updatedAt: stamp }
  return store.transaction(() => {
    store.write('projects', root.id, { ...root, goal: brief.goal, referenceIds, updatedAt: stamp })
    store.write('phase1_projects', root.id, project)
    return project
  })
}

// Local development API only. Deployment requires authentication and per-user storage.
export async function createWebApi(root: string, env: Record<string, string | undefined>, options: { trustedService?: boolean; allowedCommands?: Set<string>; afterCommand?: (store: Store, command: string) => Promise<void> } = {}) {
  const store = await Store.open(root)
  const commands = createCommands(store, new SettingsStore(store, env), env)
  const send = (res: ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    res.end(JSON.stringify(value))
  }
  const middleware = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith('/api/')) return next()
    const host = req.headers.host || ''
    const local = /^(127\.0\.0\.1|localhost):\d+$/.test(host)
    const sameOrigin = req.method === 'GET' ? (!req.headers.origin || req.headers.origin === `http://${host}`) : req.headers.origin === `http://${host}`
    if ((!options.trustedService && (!local || !sameOrigin)) || req.headers['x-synapse-web'] !== '1') {
      send(res, 403, { ok: false, error: 'Only same-origin local browser requests are accepted.' }); return
    }
    const mediaMatch = req.url.match(/^\/api\/ugc\/([a-f0-9-]{36})\/(video|scene\/(?:0|1|2))$/)
    if (req.method === 'GET' && mediaMatch) {
      try {
        const bytes = commands.media(mediaMatch[1], mediaMatch[2] === 'video' ? null : Number(mediaMatch[2].slice(-1)))
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': bytes.length, 'Content-Disposition': mediaMatch[2] === 'video' ? 'attachment; filename="synapse-ugc.mp4"' : 'inline', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        res.end(bytes)
      } catch (error) { send(res, 404, { ok: false, error: error instanceof Error ? error.message : 'Media unavailable.' }) }
      return
    }
    if (!options.trustedService && req.method === 'GET' && req.url === '/api/phase1') {
      send(res, 200, { ok: true, value: localState(store) }); return
    }
    const savingBrief = !options.trustedService && req.url === '/api/phase1/projects'
    if (req.method !== 'POST' || (!savingBrief && !['/api/command','/api/thinker'].includes(req.url))) { send(res, 404, { ok: false, error: 'Unknown API route.' }); return }
    if (!req.headers['content-type']?.startsWith('application/json')) { send(res, 415, { ok: false, error: 'JSON required.' }); return }
    try {
      const chunks: Buffer[] = []; let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 29 * 1024 * 1024) { send(res, 413, { ok: false, error: 'Upload exceeds the 20 MB file limit.' }); return }
        chunks.push(Buffer.from(chunk))
      }
      const parsedBody=JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (savingBrief) {
        send(res, 200, { ok: true, value: saveLocalBrief(store, parsedBody) }); return
      }
      if(req.url==='/api/thinker'){
        const config=parseServerEnv(env)
        const response=await handleThinkerRoute(parsedBody,{model:config.THINKER_MODEL,secret:config.OPENAI_API_KEY,openai:{responses:{create:payload=>{
          if(!config.OPENAI_API_KEY)throw Object.assign(new Error('OPENAI_API_KEY is not configured in the local server environment.'),{code:'configuration_required'})
          return requestJSON('https://api.openai.com/v1/responses',config.OPENAI_API_KEY,payload,AbortSignal.timeout(55000))
        }}}})
        send(res,response.status,await response.json());return
      }
      const body = z.object({ command: z.string().max(80), args: z.unknown().optional() }).parse(parsedBody)
      if(options.allowedCommands && !options.allowedCommands.has(body.command)) throw new Error('This operation is not available in the two-studio web application.')
      const value = await commands.handle(body.command as keyof CommandMap, body.args)
      await options.afterCommand?.(store,body.command)
      send(res, 200, { ok: true, value })
    } catch (error) {
      let message = error instanceof z.ZodError ? error.issues.map(i => i.message).join(' ') : error instanceof Error ? error.message : 'Request failed.'
      for (const [name, value] of Object.entries(env)) if (name.endsWith('_KEY') && value) message = message.replaceAll(value, '[redacted]')
      send(res, 400, { ok: false, error: message })
    }
  }
  return { middleware, close: commands.close }
}

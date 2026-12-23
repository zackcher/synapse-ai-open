import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer, type Server } from 'node:http'
import { createWebApi } from '../src/server/http'
import { DEFAULT_SETTINGS } from '../src/shared/types'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const clean of cleanup.splice(0)) await clean() })
async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'synapse-web-test-'))
  const api = await createWebApi(root, { SYNAPSE_TEXT_KEY: 'server-only-fixture-secret', SYNAPSE_ENABLE_GENERATION: 'false' })
  const server: Server = createServer((req, res) => { void api.middleware(req, res, () => { res.statusCode = 404; res.end() }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  cleanup.push(async () => { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); api.close(); rmSync(root, { recursive: true, force: true }) })
  const invoke = async (command: string, args?: unknown, origin = url) => {
    const response = await fetch(url + '/api/command', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Synapse-Web': '1' }, body: JSON.stringify({ command, args }) })
    return { status: response.status, ...await response.json() }
  }
  return { invoke, root }
}
describe('browser API migration boundaries', () => {
  it('isolates storage, keeps credentials server-side and rejects cross-origin access', async () => {
    const { invoke, root } = await setup()
    const snapshot = await invoke('snapshot')
    expect(snapshot.value.dataPath).toBe(root)
    expect(snapshot.value.projects).toEqual([])
    expect(snapshot.value.settings.keys.text).toBe(true)
    expect(JSON.stringify(snapshot)).not.toContain('server-only-fixture-secret')
    expect((await invoke('snapshot', undefined, 'https://other.example')).status).toBe(403)
    expect((await invoke('settings.save', { ...DEFAULT_SETTINGS, secrets: { text: 'browser-key' } })).ok).toBe(false)
    expect((await invoke('settings.save', { ...DEFAULT_SETTINGS, text: { ...DEFAULT_SETTINGS.text, baseUrl: 'https://other.example/v1' }, image: { ...DEFAULT_SETTINGS.image, reuseTextKey: false } })).ok).toBe(false)
  })
  it('imports actual bytes, exports them and records failure without a provider request or output', async () => {
    const { invoke } = await setup()
    const project = (await invoke('project.create', { name: 'Web test' })).value
    const other = (await invoke('project.create', { name: 'Other project' })).value
    const upload = await invoke('assets.import', { projectId: project.id, files: [{ name: 'facts.csv', base64: Buffer.from('product,price\nMug,12').toString('base64') }] })
    expect(upload.value.assets[0].table.stats[1].sum).toBe(12)
    expect((await invoke('asset.preview', { projectId: other.id, id: upload.value.assets[0].id })).ok).toBe(false)
    expect((await invoke('assets.import', { projectId: project.id, files: [{ name: '../secret.txt', base64: 'eA==' }] })).ok).toBe(false)
    const task = (await invoke('task.create', { projectId: project.id, mode: 'Create', tool: 'write', draft: 'Draft stays' })).value
    const network = vi.spyOn(globalThis, 'fetch')
    const failed = await invoke('task.run', { taskId: task.id })
    expect(failed.error).toContain('Provider requests are disabled')
    expect(network.mock.calls.every(([url]) => String(url).startsWith('http://127.0.0.1:'))).toBe(true)
    const snapshot = (await invoke('snapshot')).value
    expect(snapshot.outputs).toEqual([])
    expect(snapshot.runs[0].status).toBe('failed')
    expect(snapshot.tasks[0].draft).toBe('Draft stays')
    const archive = (await invoke('project.export', { id: project.id })).value
    const data = JSON.parse(Buffer.from(archive.base64, 'base64').toString())
    expect(Buffer.from(data.assets[0].base64, 'base64').toString()).toBe('product,price\nMug,12')
    expect(JSON.stringify(data)).not.toContain('server-only-fixture-secret')
  })
})

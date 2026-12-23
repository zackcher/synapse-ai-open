import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createWebApi } from '../src/server/http'
import { EMPTY_PHASE1_BRIEF } from '../src/shared/phase1'

it('saves local briefs, rejects invalid updates and keeps generation off', async () => {
  const root = mkdtempSync(join(tmpdir(), 'synapse-brief-'))
  const api = await createWebApi(root, {})
  const server = createServer((req, res) => { void api.middleware(req, res, () => res.end()) })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port
    const url = origin + '/api/phase1'
    const headers = { 'X-Synapse-Web': '1', 'Content-Type': 'application/json', Origin: origin }
    const save = (body: unknown) => fetch(url + '/projects', { method: 'POST', headers, body: JSON.stringify(body) })
    expect((await fetch(url)).status).toBe(403)
    expect((await fetch(url, { headers: { ...headers, Origin: 'https://other.example' } })).status).toBe(403)
    const brief = { ...EMPTY_PHASE1_BRIEF, productName: 'Bottle' }
    const { value: { id } } = await (await save({ brief })).json()
    expect((await save({ projectId: id, brief: { ...brief, duration: 81 } })).status).toBe(400)
    expect((await save({ projectId: id, brief: { ...brief, audience: 'Hikers' } })).status).toBe(200)
    const { value } = await (await fetch(url, { headers })).json()
    expect(value).toMatchObject({ enabled: false, configured: false, generations: [],
      projects: [{ id, brief: { productName: 'Bottle', audience: 'Hikers' } }] })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    api.close()
    rmSync(root, { recursive: true, force: true })
  }
})

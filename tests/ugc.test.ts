import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, id, now } from '../src/server/store'
import { SettingsStore } from '../src/server/settings'
import { UgcService } from '../src/server/ugc-service'
import { submitSeedance, retrieveSeedance, speechMatches } from '../src/server/ugc-providers'
import { blankUgc } from '../src/shared/ugc'

describe('UGC persistence and provider boundaries', () => {
  it('persists confirmed product and configuration and refuses unpaid submission', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'synapse-ugc-'))
    const store = await Store.open(folder)
    try {
      const projectId = id()
      store.put('projects', { id: projectId, name: 'Mug', goal: '', instructions: '', referenceIds: [], createdAt: now(), updatedAt: now() })
      const assetId = id(); writeFileSync(store.assetPath(assetId), Buffer.from('photo'))
      store.put('assets', { id: assetId, projectId, name: 'product.png', mime: 'image/png', kind: 'image', size: 5, createdAt: now() })
      const env = { SYNAPSE_ENABLE_GENERATION: 'false' }
      const service = new UgcService(store, new SettingsStore(store, env), env)
      const draft = { ...blankUgc(projectId), productImageId: assetId, productName: 'Mug', facts: ['Dishwasher safe'], price: '$29', offer: '10% off', cta: 'Shop now' }
      service.update(projectId, draft)
      expect(service.confirm(projectId).factsConfirmed).toBe(true)
      service.update(projectId, { ...draft, presenterId: 'noah', language: 'French' })
      expect(service.get(projectId).project.factsConfirmed).toBe(true)
      expect(() => service.start(projectId)).toThrow(/script first/)
      await expect(service.script(projectId)).rejects.toThrow(/disabled/)
      expect(service.get(projectId).job).toBeNull()
      const reopen = await Store.open(folder)
      try { expect(new UgcService(reopen, new SettingsStore(reopen, env), env).get(projectId).project.presenterId).toBe('noah') }
      finally { reopen.close() }
    } finally { store.close(); rmSync(folder, { recursive: true, force: true }) }
  })
  it('uses documented Seedance task shape and validates status without a live call', async () => {
    const calls: { url: string; body?: any }[] = []
    const fake: typeof fetch = async (input, init) => {
      const url = String(input); calls.push({ url, body: init?.body && JSON.parse(init.body as string) })
      return Response.json(url.endsWith('/abc-123') ? { id: 'abc-123', status: 'succeeded', content: { video_url: 'https://example.com/video.mp4' }, ratio: '9:16', duration: 5, generate_audio: true } : { id: 'abc-123' })
    }
    const taskId = await submitSeedance('https://operator.las.ap-southeast-1.bytepluses.com/', 'mock-key', 'dreamina-seedance-2-0-260128', 'Speak exactly', Buffer.from('png'), fake)
    expect(taskId).toBe('abc-123')
    expect(calls[0].body).toMatchObject({ ratio: '9:16', duration: 5, generate_audio: true, resolution: '720p' })
    expect(calls[0].body.content[1].role).toBe('reference_image')
    expect((await retrieveSeedance('https://operator.las.ap-southeast-1.bytepluses.com/', 'mock-key', taskId, fake)).status).toBe('succeeded')
    expect(speechMatches('Shop now!', 'Shop now.')).toBe(true)
    expect(speechMatches('Shop now', 'Buy today')).toBe(false)
  })
})

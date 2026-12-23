import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'

// Authentication is mocked only to exercise authenticated video version handling.
// Missing-token rejection is covered separately; production JWT validation stays intact.
vi.mock('jose', () => ({
  createRemoteJWKSet: vi.fn(() => vi.fn()),
  jwtVerify: vi.fn(async () => ({ payload: { sub: 'fixture-access-subject' } }))
}))
import { handle } from '../cloudflare/legacy-gateway'

afterEach(() => vi.restoreAllMocks())
const projectId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
const owner = createHash('sha256').update('fixture-access-subject').digest('hex')
const renderer = 'https://renderer.example.com'
const env = () => ({
  SYNAPSE_SERVICE_TOKEN: 'fixture-service-secret-at-least-32-characters',
  MEDIA: { put: vi.fn(), get: vi.fn() },
  ASSETS: { fetch: vi.fn(async () => new Response('app')) },
  ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
  ACCESS_AUD: 'fixture-audience',
  RENDER_SERVICE_URL: renderer
}) as any
const request = () => new Request('https://studio.example.com/api/ugc/' + projectId + '/video', {
  headers: { 'Cf-Access-Jwt-Assertion': 'authenticated-fixture', 'X-Synapse-Web': '1' }
})
function snapshot(status: string, path: string | null, fingerprint = 'render-v2') {
  return {
    ok: true,
    value: {
      project: { id: projectId, videoPath: path, videoFingerprint: fingerprint },
      job: { projectId, status }
    }
  }
}
function service(state: ReturnType<typeof snapshot>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === renderer + '/api/command') {
      expect(init?.method).toBe('POST')
      const body = JSON.parse(String(init?.body))
      expect(body).toEqual({ command: 'ugc.get', args: { projectId } })
      const headers = new Headers(init?.headers)
      expect(headers.get('X-Synapse-Owner')).toBe(owner)
      return Response.json(state)
    }
    if (url === renderer + '/api/ugc/' + projectId + '/video') {
      return new Response('current-renderer-video', { headers: { 'Content-Type': 'video/mp4' } })
    }
    throw new Error('Unexpected fixture URL: ' + url)
  })
}
it('refuses historical R2 video when the latest generation job failed', async () => {
  const e = env()
  const calls = service(snapshot('failed', '/data/old-video.mp4', 'render-v1'))
  e.MEDIA.get.mockResolvedValue({ body: 'stale-r2-video', size: 14, customMetadata: { version: 'render-v1' } })
  const response = await handle(request(), e)
  expect(response.status).toBe(404)
  expect(e.MEDIA.get).not.toHaveBeenCalled()
  expect(calls).toHaveBeenCalledTimes(1)
})
it('refuses historical R2 video after editing removes the approved export', async () => {
  const e = env()
  const calls = service(snapshot('ready', null))
  e.MEDIA.get.mockResolvedValue({ body: 'stale-r2-video', size: 14, customMetadata: { version: 'render-v1' } })
  const response = await handle(request(), e)
  expect(response.status).toBe(404)
  expect(e.MEDIA.get).not.toHaveBeenCalled()
  expect(calls).toHaveBeenCalledTimes(1)
})
it('delivers a current owner-scoped R2 video after validating its render version', async () => {
  const e = env()
  const calls = service(snapshot('ready', '/data/current-video.mp4'))
  e.MEDIA.get.mockResolvedValue({ body: 'current-r2-video', size: 16, customMetadata: { version: 'render-v2' } })
  const response = await handle(request(), e)
  expect(response.status).toBe(200)
  expect(await response.text()).toBe('current-r2-video')
  expect(e.MEDIA.get).toHaveBeenCalledWith(owner + '/ugc/' + projectId + '/video')
  expect(calls).toHaveBeenCalledTimes(1)
})
it('falls back to the verified renderer when R2 contains an older version', async () => {
  const e = env()
  const calls = service(snapshot('ready', '/data/current-video.mp4'))
  e.MEDIA.get.mockResolvedValue({ body: 'stale-r2-video', size: 14, customMetadata: { version: 'render-v1' } })
  const response = await handle(request(), e)
  expect(response.status).toBe(200)
  expect(await response.text()).toBe('current-renderer-video')
  expect(e.MEDIA.get).toHaveBeenCalledWith(owner + '/ugc/' + projectId + '/video')
  expect(calls).toHaveBeenCalledTimes(2)
})
it('retains the rendering version on authenticated R2 video writes', async () => {
  const e = env()
  const response = await handle(new Request('https://studio.example.com/internal/media/' + owner + '/ugc/' + projectId + '/video', {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer ' + e.SYNAPSE_SERVICE_TOKEN,
      'Content-Type': 'video/mp4',
      'Content-Length': '3',
      'X-Synapse-Media-Version': 'render-v2'
    },
    body: 'mp4'
  }), e)
  expect(response.status).toBe(200)
  expect(e.MEDIA.put.mock.calls[0][0]).toBe(owner + '/ugc/' + projectId + '/video')
  expect(e.MEDIA.put.mock.calls[0][2].customMetadata).toEqual({ version: 'render-v2' })
})

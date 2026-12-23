import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { authenticate, handle } from '../cloudflare/worker'
import type { Env } from '../cloudflare/native/types'

const origin = 'https://studio.example.com'
const audience = 'synthetic-access-test-audience'
const subject = 'synthetic-access-test-subject'
let trusted: Awaited<ReturnType<typeof generateKeyPair>>
let untrusted: Awaited<ReturnType<typeof generateKeyPair>>
let publicJwk: Awaited<ReturnType<typeof exportJWK>>
let sequence = 0

beforeAll(async () => {
 trusted = await generateKeyPair('RS256')
 untrusted = await generateKeyPair('RS256')
 publicJwk = { ...await exportJWK(trusted.publicKey), kid: 'ephemeral-test-key', alg: 'RS256', use: 'sig' }
})
afterEach(() => vi.restoreAllMocks())

function fixture() {
 const domain = 'synapse-auth-test-' + (++sequence) + '.cloudflareaccess.com'
 const assets = vi.fn(async () => new Response('private-app', { headers: { 'Content-Type': 'text/html' } }))
 const env = { ACCESS_TEAM_DOMAIN: domain, ACCESS_AUD: audience, ASSETS: { fetch: assets } } as unknown as Env
 const issuer = 'https://' + domain
 return { env, assets, issuer }
}
function mockCertificates(issuer: string) {
 return vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
  const url = input instanceof Request ? input.url : String(input)
  if (url !== issuer + '/cdn-cgi/access/certs') throw Error('Unexpected test network request: ' + url)
  return Response.json({ keys: [publicJwk] })
 })
}
async function token(issuer: string, options: { audience?: string; expired?: boolean; invalidSignature?: boolean } = {}) {
 return new SignJWT({})
  .setProtectedHeader({ alg: 'RS256', kid: 'ephemeral-test-key' })
  .setSubject(subject).setIssuer(issuer).setAudience(options.audience || audience)
  .setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + (options.expired ? -60 : 300))
  .sign(options.invalidSignature ? untrusted.privateKey : trusted.privateKey)
}
const signed = (path: string, jwt?: string) => new Request(origin + path, {
 headers: jwt ? { 'Cf-Access-Jwt-Assertion': jwt } : {}
})

describe('real Cloudflare Access JWT validation', () => {
 it('verifies signed static requests before serving the app, assets and samples', async () => {
  const { env, assets, issuer } = fixture()
  const fetcher = mockCertificates(issuer), jwt = await token(issuer)
  for (const path of ['/', '/assets/studio.js', '/samples/synapse-sample-15s.mp4']) {
   const response = await handle(signed(path, jwt), env)
   expect(response.status).toBe(200)
   expect(await response.text()).toBe('private-app')
  }
  expect(assets).toHaveBeenCalledTimes(3)
  expect(fetcher).toHaveBeenCalledTimes(1)
  const owner = await authenticate(signed('/', jwt), env)
  expect(owner).toBe(createHash('sha256').update(subject).digest('hex'))
 })

 it('rejects missing identities without fetching certificates or static assets', async () => {
  const { env, assets } = fixture(), fetcher = vi.spyOn(globalThis, 'fetch')
  expect((await handle(signed('/'), env)).status).toBe(403)
  expect((await handle(signed('/api/command'), env)).status).toBe(401)
  expect(assets).not.toHaveBeenCalled()
  expect(fetcher).not.toHaveBeenCalled()
 })

 it.each(['wrong audience', 'wrong issuer', 'expired token', 'invalid signature'] as const)(
  'rejects %s on static and API requests', async rejection => {
   const { env, assets, issuer } = fixture()
   mockCertificates(issuer)
   const jwt = await token(rejection === 'wrong issuer' ? 'https://another-test.cloudflareaccess.com' : issuer, {
    audience: rejection === 'wrong audience' ? 'another-test-audience' : audience,
    expired: rejection === 'expired token', invalidSignature: rejection === 'invalid signature'
   })
   expect((await handle(signed('/', jwt), env)).status).toBe(403)
   expect((await handle(signed('/api/command', jwt), env)).status).toBe(401)
   expect(assets).not.toHaveBeenCalled()
  }
 )
})

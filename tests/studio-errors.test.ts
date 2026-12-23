import { afterEach, describe, expect, it, vi } from 'vitest'
import { customerError } from '../src/renderer/src/StudioWorkspace'
import { phase1Request } from '../src/renderer/src/api'

afterEach(()=>vi.restoreAllMocks())
const expiredKey='OpenAI rejected the configured server credential. Your API key has expired. Create a new API key to continue.'
describe('studio errors preserve the actual failing service',()=>{
 it.each([expiredKey,'OpenAI rejected the configured server credential. Invalid API key.'])('shows actionable provider credential recovery for %s',message=>{
  expect(customerError(message)).toContain('OPENAI_API_KEY')
  expect(customerError(message)).not.toMatch(/private session|sign.in/i)
 })
 it.each(['Sign in through Cloudflare Access, then reload Synapse.','Your Cloudflare Access session needs a new sign-in. Reload this page, sign in, then check the job status before submitting again.'])('recognizes actual Access errors: %s',message=>{
  expect(customerError(message)).toContain('private session needs a new sign-in')
 })
 it('does not present Access key-service downtime as a user session failure',()=>{
  const message='Synapse could not reach Cloudflare Access to verify your session. Refresh in a moment.'
  expect(customerError(message)).toBe(message)
 })
 it.each(['The media URL has expired.','Kling face session was not found.'])('does not treat unrelated expiry/session as authentication: %s',message=>{
  expect(customerError(message)).not.toContain('private session')
 })
 it('reads the safe provider error even when its HTTP status is 401',async()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({ok:false,error:expiredKey},{status:401}))
  await expect(phase1Request('/api/thinker')).rejects.toThrow(expiredKey)
  expect(fetcher).toHaveBeenCalledTimes(1)
 })
 it('preserves the Worker Access JSON error',async()=>{
  const message='Sign in through Cloudflare Access, then reload Synapse.'
  vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({ok:false,error:message},{status:401}))
  await expect(phase1Request('/api/phase1')).rejects.toThrow(message)
 })
 it.each([401,302,303,307])('recognizes non-JSON authentication response %s without retrying',async status=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('Sign in',{status}))
  await expect(phase1Request('/api/phase1')).rejects.toThrow('Cloudflare Access session needs a new sign-in')
  expect(fetcher).toHaveBeenCalledTimes(1)
 })
 it('recognizes a browser opaque Access redirect without resubmitting',async()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValue({type:'opaqueredirect',status:0} as Response)
  await expect(phase1Request('/api/thinker',{requestId:'fixture'})).rejects.toThrow('Cloudflare Access session needs a new sign-in')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls[0][1]).toMatchObject({method:'POST',redirect:'manual'})
 })
 it('keeps an upstream HTML 503 distinct from a session failure',async()=>{
  vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('<h1>Unavailable</h1>',{status:503}))
  await expect(phase1Request('/api/phase1')).rejects.toThrow('unexpected response (HTTP 503)')
 })
})

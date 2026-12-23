import { readFileSync } from 'node:fs'
import type { Asset, Model, Settings, Source } from '../shared/types'
import { Store } from './store'

export type Message = { role: 'user' | 'assistant'; text: string; images?: { url: string }[] }
export type TextResult = { text: string; sources: Source[]; searched: boolean }
export type Fetcher = typeof fetch
export function endpoint(base: string, route: string) { return `${base.replace(/\/+$/, '')}/${route}` }
export function safeError(error: unknown, secrets: string[] = []): string {
  let message = error instanceof Error ? error.message : 'The request failed.'
  for (const secret of secrets) if (secret) message = message.split(secret).join('[redacted]')
  return message.replace(/(?:sk-|jv_live_)[A-Za-z0-9_\-]{8,}/g, '[redacted]').slice(0, 1200)
}
export async function requestJSON(url: string, key: string, body: unknown | FormData, signal?: AbortSignal, fetcher: Fetcher = fetch): Promise<any> {
  const multipart = body instanceof FormData
  let response: Response
  try {
    response = await fetcher(url, { method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${key}`, ...(multipart ? {} : { 'Content-Type': 'application/json' }) }, body: multipart ? body : JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(240000)]) : AbortSignal.timeout(240000) })
  } catch (error) {
    if (signal?.aborted) throw new Error('Request cancelled. The provider may still charge for work already started.')
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) throw new Error('The provider timed out after 4 minutes. The request may have been processed; review before retrying.')
    throw new Error('Could not reach the provider. Check the base URL, internet connection, proxy, or firewall.')
  }
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    const hints: Record<number, string> = { 400: 'The selected model may not support this operation or setting.', 401: 'Check the API key in Settings.', 403: 'This account needs access to the selected model or capability.', 404: 'Check the base URL and exact model ID.', 422: 'The provider rejected the request shape.', 429: 'Check API credit, billing, or rate limits; retry later.', 529: 'The provider is overloaded. Retry later.' }
    const detail = typeof payload?.error?.message === 'string' ? payload.error.message : typeof payload?.message === 'string' ? payload.message : ''
    throw new Error(safeError(new Error(`Provider error ${response.status}. ${hints[response.status] ?? 'Try again later.'} ${detail}`), [key]))
  }
  if (!payload) throw new Error('The provider returned a non-JSON response. Check the API base URL.')
  return payload
}
export function parseResponses(payload: any, requireSearch: boolean): TextResult {
  if (payload.status && payload.status !== 'completed') throw new Error(`The provider response is ${payload.status}; no complete output was saved. Check output limits or retry.`)
  const blocks = (payload.output ?? []).filter((o: any) => o.type === 'message').flatMap((m: any) => m.content ?? [])
  const refusal = blocks.find((b: any) => b.type === 'refusal')
  if (refusal) throw new Error(`The provider declined this request: ${String(refusal.refusal ?? 'Try different instructions.').slice(0, 500)}`)
  let text = ''; const sources: Source[] = []
  for (const b of blocks.filter((b: any) => b.type === 'output_text')) {
    const offset = text.length
    for (const a of b.annotations ?? []) if (a.type === 'url_citation' && /^https?:\/\//.test(a.url)) sources.push({ url: a.url, title: a.title || a.url, start: offset + a.start_index, end: offset + a.end_index })
    text += String(b.text ?? '') + '\n'
  }
  const searched = (payload.output ?? []).some((o: any) => o.type === 'web_search_call' && o.status === 'completed')
  if (!text.trim()) throw new Error('The provider returned no text output.')
  if (requireSearch && (!searched || sources.length === 0)) throw new Error('Research did not return a completed web search with traceable citations. Nothing was presented as live research. Check this model’s web-search access.')
  return { text: text.trimEnd(), sources, searched }
}
export async function textRequest(config: Settings['text'], key: string, model: Model, instructions: string, messages: Message[], options: { research?: boolean; schema?: object; signal?: AbortSignal } = {}, fetcher: Fetcher = fetch): Promise<TextResult> {
  if (messages.some(m => m.images?.length) && !model.vision) throw new Error('Select a model explicitly configured with vision support to analyze image attachments.')
  if (options.research && (!model.research || config.apiStyle !== 'responses')) throw new Error('Research setup required: select a Responses API model with web search enabled in Settings.')
  if (config.apiStyle === 'responses') {
    const payload = await requestJSON(endpoint(config.baseUrl, 'responses'), key, {
      model: model.id, store: false, instructions,
      input: messages.map(m => ({ role: m.role, content: [{ type: m.role === 'assistant' ? 'output_text' : 'input_text', text: m.text }, ...(m.images ?? []).map(i => ({ type: 'input_image', image_url: i.url, detail: 'auto' }))] })),
      ...(options.research ? { tools: [{ type: 'web_search' }], tool_choice: 'required' } : {}),
      ...(options.schema ? { text: { format: { type: 'json_schema', name: 'comparison', strict: true, schema: options.schema } } } : {})
    }, options.signal, fetcher)
    return parseResponses(payload, !!options.research)
  }
  const payload = await requestJSON(endpoint(config.baseUrl, 'chat/completions'), key, {
    model: model.id,
    messages: [{ role: 'system', content: instructions }, ...messages.map(m => ({ role: m.role, content: m.images?.length ? [{ type: 'text', text: m.text }, ...m.images.map(i => ({ type: 'image_url', image_url: { url: i.url } }))] : m.text }))],
    ...(options.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'comparison', strict: true, schema: options.schema } } } : {})
  }, options.signal, fetcher)
  const choice = payload.choices?.[0]
  if (choice?.finish_reason !== 'stop') throw new Error(`No complete answer returned (${choice?.finish_reason ?? 'missing response'}). Check model capability and output limits.`)
  if (typeof choice.message?.content !== 'string' || !choice.message.content.trim()) throw new Error('The provider returned no usable answer.')
  return { text: choice.message.content, sources: [], searched: false }
}
export function imageData(store: Store, asset: Asset) { return `data:${asset.mime};base64,${readFileSync(store.assetPath(asset.id)).toString('base64')}` }
export async function imageRequest(config: Settings['image'], key: string, prompt: string, options: { size: string; quality: string; format: string }, images: { bytes: Buffer; mime: string; name: string }[], signal?: AbortSignal, fetcher: Fetcher = fetch): Promise<Buffer> {
  let body: unknown | FormData = { model: config.model, prompt, n: 1, size: options.size, quality: options.quality, output_format: options.format }
  if (images.length) {
    const form = new FormData()
    for (const [key, value] of Object.entries(body as object)) form.append(key, String(value))
    for (const input of images) form.append('image[]', new Blob([new Uint8Array(input.bytes)], { type: input.mime }), input.name)
    body = form
  }
  const payload = await requestJSON(endpoint(config.baseUrl, images.length ? 'images/edits' : 'images/generations'), key, body, signal, fetcher)
  const b64 = payload.data?.[0]?.b64_json
  if (typeof b64 !== 'string' || !b64.length || b64.length > 70 * 1024 * 1024 || !/^[A-Za-z0-9+/=\r\n]+$/.test(b64)) throw new Error('The provider did not return base64 image data. This adapter requires the GPT Image API; URL-only or text responses are not accepted.')
  return Buffer.from(b64, 'base64')
}
export async function discoverModels(base: string, key: string, fetcher: Fetcher = fetch): Promise<string[]> {
  let response: Response
  try { response = await fetcher(endpoint(base, 'models'), { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(20000) }) }
  catch { throw new Error('Connection test could not reach the provider. Check the base URL and network.') }
  if (!response.ok) throw new Error(`Connection test failed (${response.status}). Check the base URL, key, and account access.`)
  const payload = await response.json() as any
  const list = Array.isArray(payload) ? payload : payload.data ?? payload.models
  if (!Array.isArray(list)) throw new Error('This provider does not expose the expected models list. Check its API compatibility.')
  return list.map((m: any) => typeof m === 'string' ? m : m.id ?? m.name).filter((v: unknown): v is string => typeof v === 'string')
}

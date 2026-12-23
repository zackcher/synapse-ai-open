import { z } from 'zod'
import { MODE_TOOLS } from '../shared/types'
const text = z.string().max(200000)
export const recordId = z.string().uuid()
export const mode = z.enum(['Create', 'Ask', 'Analyze', 'Decide'])
export const tool = z.enum(['image', 'edit-image', 'write', 'code', 'brief', 'chat', 'research', 'analyze', 'compare', 'jev'])
export const criterion = z.object({ id: recordId, name: z.string().min(1).max(300), weight: z.number().finite().min(0).max(1000) })
export const decisionInput = z.object({ options: z.array(z.object({ id: recordId, name: z.string().max(300), evidence: text })).max(20), criteria: z.array(criterion).max(20), assumptions: text })
export const taskPatch = z.object({
  title: z.string().min(1).max(200).optional(), mode: mode.optional(), tool: tool.optional(), model: z.string().max(200).optional(),
  draft: text.optional(), attachmentIds: z.array(recordId).max(30).optional(), selectedOutputId: recordId.nullable().optional(),
  image: z.object({ size: z.enum(['1024x1024', '1536x1024', '1024x1536']), quality: z.enum(['auto', 'low', 'medium', 'high']), format: z.enum(['png', 'jpeg', 'webp']), preservation: text, useSelected: z.boolean() }).optional(),
  decision: decisionInput.optional(), codeFilename: z.string().max(120).optional()
}).strict()
export const providerUrl = z.string().url().max(500).refine(value => {
  const u = new URL(value)
  return !u.username && !u.password && !u.search && !u.hash && (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)))
}, 'Use HTTPS, or HTTP on localhost only. Do not include credentials or query parameters in a base URL.')
export const settingsSchema = z.object({
  text: z.object({ baseUrl: providerUrl, apiStyle: z.enum(['responses', 'chat']), models: z.array(z.object({ id: z.string().trim().min(1).max(200), label: z.string().trim().min(1).max(100), vision: z.boolean(), research: z.boolean() })).min(1).max(30) }),
  image: z.object({ baseUrl: providerUrl, model: z.string().trim().regex(/^gpt-image-[a-zA-Z0-9.\-]+$/, 'This adapter requires a GPT Image model ID.'), reuseTextKey: z.boolean() }),
  jev: z.object({ baseUrl: providerUrl, model: z.string().trim().min(1).max(200) }),
  secrets: z.object({ text: z.string().max(1000).optional(), image: z.string().max(1000).optional(), jev: z.string().max(1000).optional() }).optional()
}).superRefine((s, ctx) => {
  if (new Set(s.text.models.map(m => m.id)).size !== s.text.models.length) ctx.addIssue({ code: 'custom', message: 'Model IDs must be unique.', path: ['text', 'models'] })
  if (s.text.apiStyle === 'chat' && s.text.models.some(m => m.research)) ctx.addIssue({ code: 'custom', message: 'Web research requires the Responses API. Disable research for Chat Completions models.', path: ['text'] })
  if (s.image.reuseTextKey && new URL(s.text.baseUrl).origin !== new URL(s.image.baseUrl).origin) ctx.addIssue({ code: 'custom', message: 'Sharing a key requires the same provider origin. Configure a separate image key for another host.', path: ['image'] })
})
export function validateMode(modeValue: keyof typeof MODE_TOOLS, toolValue: string) {
  if (!MODE_TOOLS[modeValue].some(t => t.id === toolValue)) throw new Error('Select a tool supported by this mode.')
}
export function safeFilename(value: string, fallback = 'output.txt') {
  const clean = value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 120)
  return !clean || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(clean) ? fallback : clean
}

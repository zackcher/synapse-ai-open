import { z } from 'zod'
import { providerHttpError, providerTransportError } from '../provider-http'
import { DEFAULT_MOTION_NEGATIVE_PROMPT, KLING_MOTION_CFG_SCALE, KLING_MOTION_MODE } from '../../../shared/phase2'

export const KLING_NEGATIVE_PROMPT = DEFAULT_MOTION_NEGATIVE_PROMPT
export const KLING_RESTING_MOUTH = 'soft, subtle, understated mouth movements with a relaxed jaw'
export const KLING_CAMERA_GROUNDING = 'static shot with very subtle handheld iPhone micro-sway, natural autofocus, natural real-time speed, grounded human physics, candid UGC vibe.'
export const KLING_PRODUCT_GRIP = 'holding the item steadily with a relaxed grip'

export const KlingMotionPlanSchema = z.object({
 prompt: z.string().trim().min(1).max(800),
 negative_prompt: z.string().trim().min(1).max(1200),
 cfg_scale: z.literal(KLING_MOTION_CFG_SCALE),
 mode: z.literal(KLING_MOTION_MODE),
}).strict()

export type KlingMotionPlan = z.infer<typeof KlingMotionPlanSchema>
export type KlingMotionPromptProvider = { generate(rawDescription: string): Promise<KlingMotionPlan> }

const SYSTEM_PROMPT = `You are an expert Motion Prompt Engineer for an AI UGC video generation pipeline using the Kling AI image-to-video API. Translate the supplied raw user motion description into a concise English prompt optimized for realistic image-to-video motion.

Rules:
1. Use only one or two subtle human micro-movements, such as natural breathing, a gentle head nod, or a soft blink. Avoid multi-step actions.
2. Always include the exact phrase "${KLING_RESTING_MOUTH}". Keep the mouth relaxed and closed for downstream lip-sync.
3. If the source indicates a product is held, include the exact phrase "${KLING_PRODUCT_GRIP}" and keep hands mostly still.
4. Always include this exact camera and physics grounding: "${KLING_CAMERA_GROUNDING}"
5. Keep the complete positive prompt between 25 and 45 words. Use direct instructions, natural real-time speed, grounded human physics, and a candid UGC feel.
6. Preserve the source's intended scene and product facts. Do not invent actions, people, props, or product claims.
7. Return exactly one JSON object matching the provided schema. The negative_prompt, cfg_scale, and mode values are fixed and must be copied exactly.`

export function buildKlingMotionPromptRequest(rawDescription: string, model: string) {
 if (!rawDescription.trim()) throw new Error('A saved Kling motion direction is required.')
 if (!model.trim()) throw new Error('THINKER_MODEL must not be empty.')
 return {
  model: model.trim(),
  instructions: SYSTEM_PROMPT,
  input: [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify({ raw_user_motion_description: rawDescription.slice(0, 4000) }) }] }],
  reasoning: { effort: 'low' as const },
  max_output_tokens: 500,
  text: { format: {
   type: 'json_schema' as const,
   name: 'synapse_kling_motion_plan',
   strict: true,
   schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
     prompt: { type: 'string' },
     negative_prompt: { type: 'string', enum: [KLING_NEGATIVE_PROMPT] },
     cfg_scale: { type: 'number', enum: [KLING_MOTION_CFG_SCALE] },
     mode: { type: 'string', enum: [KLING_MOTION_MODE] },
    },
    required: ['prompt', 'negative_prompt', 'cfg_scale', 'mode'],
   },
  } },
 }
}

function responseText(response: unknown): string {
 if (!response || typeof response !== 'object') throw new Error('OpenAI returned an invalid motion-plan response.')
 const data = response as Record<string, unknown>
 if (data.status !== undefined && data.status !== 'completed') throw new Error('OpenAI did not complete the motion-plan request. Check provider history before explicitly regenerating; no automatic retry was made.')
 if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text
 const output = Array.isArray(data.output) ? data.output : []
 const text = output.flatMap(item => {
  if (!item || typeof item !== 'object') return []
  const content = (item as Record<string, unknown>).content
  return Array.isArray(content) ? content : []
 }).flatMap(item => item && typeof item === 'object' && (item as Record<string, unknown>).type === 'output_text' && typeof (item as Record<string, unknown>).text === 'string' ? [(item as Record<string, unknown>).text as string] : []).join('')
 if (!text.trim()) throw new Error('OpenAI returned no structured motion plan. Check the request and model access before explicitly regenerating.')
 return text
}

function escaped(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

function normalizePromptContent(plan: KlingMotionPlan, rawDescription: string): KlingMotionPlan {
 let actions = plan.prompt.trim()
 for (const clause of [KLING_RESTING_MOUTH, KLING_CAMERA_GROUNDING, KLING_PRODUCT_GRIP]) {
  actions = actions.replace(new RegExp(escaped(clause), 'giu'), ' ')
 }
 actions = actions.replace(/\s+/gu, ' ').replace(/^[\s,;:.!?-]+|[\s,;:.!?-]+$/gu, '').trim()
 const productHeld = /(?:\b(?:hold|holds|held|holding|grip)\b.{0,80}\b(?:product|item|device|bottle|package|packaging|ssd|phone|tablet|camera|in (?:his|her|their|the|one) hand)\b)|(?:\b(?:product|item|device|bottle|package|packaging|ssd|phone|tablet|camera)\b.{0,35}\b(?:in (?:his|her|their|the|one) hand|held|holding|grip)\b)/iu.test(rawDescription)
 const required = [KLING_RESTING_MOUTH, ...(productHeld ? [KLING_PRODUCT_GRIP] : []), KLING_CAMERA_GROUNDING]
 const availableActionWords = 45 - required.join(' ').split(/\s+/u).length
 const actionWords = actions ? actions.split(/\s+/u).slice(0, availableActionWords) : ['The', 'presenter', 'breathes', 'naturally', 'and', 'blinks', 'softly']
 const prompt = [actionWords.join(' '), ...required].filter(Boolean).join('; ')
 const words = prompt.split(/\s+/u).filter(Boolean)
 if (words.length < 25 || words.length > 45) throw new Error('The motion plan must contain 25–45 words. No Kling task was submitted; explicitly regenerate to try again.')
 return { ...plan, prompt }
}

export class OpenAIKlingMotionPromptProvider implements KlingMotionPromptProvider {
 constructor(private config: { apiKey: string; model: string }, private transport: typeof fetch = (...args) => globalThis.fetch(...args)) {}

 async generate(rawDescription: string): Promise<KlingMotionPlan> {
  if (!this.config.apiKey) throw new Error('Configure OPENAI_API_KEY on the server to create a structured Kling motion prompt. No Kling task was submitted.')
  let response: Response
  try {
   response = await this.transport('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + this.config.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(buildKlingMotionPromptRequest(rawDescription, this.config.model)),
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
   })
  } catch (error) { throw providerTransportError(error, 'OpenAI motion prompt', [this.config.apiKey]) }
  if (response.status >= 300 && response.status < 400) throw new Error('OpenAI returned an unexpected redirect for the motion plan. Credentials were not forwarded; no Kling task was submitted.')
  if (!response.ok) throw await providerHttpError(response, 'OpenAI motion prompt', [this.config.apiKey])
  let parsed: unknown
  try { parsed = JSON.parse(responseText(await response.json())) } catch {
   throw new Error('OpenAI returned invalid structured motion JSON. No Kling task was submitted; explicitly regenerate to try again.')
  }
  const plan = KlingMotionPlanSchema.safeParse(parsed)
  if (!plan.success) throw new Error('OpenAI motion plan must contain prompt, the fixed negative_prompt, cfg_scale 0.45, and mode pro. No Kling task was submitted; explicitly regenerate to try again.')
  return normalizePromptContent(plan.data, rawDescription)
 }
}

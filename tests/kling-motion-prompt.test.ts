import { describe, expect, it, vi } from 'vitest'
import {
 KLING_CAMERA_GROUNDING, KLING_NEGATIVE_PROMPT, KLING_PRODUCT_GRIP, KLING_RESTING_MOUTH,
 OpenAIKlingMotionPromptProvider, buildKlingMotionPromptRequest,
} from '../src/domain/providers/kling/kling-motion-prompt.provider'

const prompt = 'Natural breathing and a soft blink; soft, subtle, understated mouth movements with a relaxed jaw. static shot with very subtle handheld iPhone micro-sway, natural autofocus, natural real-time speed, grounded human physics, candid UGC vibe.'
const plan = { prompt, negative_prompt: KLING_NEGATIVE_PROMPT, cfg_scale: 0.45, mode: 'pro' as const }

describe('structured Kling motion prompt', () => {
 it('builds a strict JSON-schema OpenAI request with the concise motion rules', () => {
  const request = buildKlingMotionPromptRequest('A creator holds the product at their desk.', 'fixture-model')
  expect(request.model).toBe('fixture-model')
  expect(request.instructions).toContain(KLING_RESTING_MOUTH)
  expect(request.instructions).toContain(KLING_CAMERA_GROUNDING)
  expect(request.instructions).toContain(KLING_PRODUCT_GRIP)
  expect(request.text.format).toMatchObject({ type: 'json_schema', strict: true, name: 'synapse_kling_motion_plan' })
  expect(request.input[0].content[0].text).toContain('A creator holds the product at their desk.')
 })

 it('accepts only a 25–45 word plan with the subtle-mouth and camera clauses', async () => {
  const transport = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'completed', output_text: JSON.stringify(plan) }))
  const provider = new OpenAIKlingMotionPromptProvider({ apiKey: 'fixture-secret', model: 'fixture-model' }, transport as typeof fetch)
  const result = await provider.generate('A creator sits at a desk.')
  expect(result).toMatchObject({ negative_prompt: KLING_NEGATIVE_PROMPT, cfg_scale: 0.45, mode: 'pro' })
  expect(result.prompt).toContain(KLING_RESTING_MOUTH)
  expect(result.prompt).toContain(KLING_CAMERA_GROUNDING)
  expect(result.prompt.split(/\s+/u)).toHaveLength(34)
  expect(transport).toHaveBeenCalledTimes(1)
  const [, init] = transport.mock.calls[0]
  expect(init?.redirect).toBe('manual')
  expect(JSON.parse(String(init?.body)).model).toBe('fixture-model')
 })

 it('adds the required steady grip clause when the saved direction holds a product', async () => {
  const heldPlan = { ...plan, prompt: prompt.replace('Natural breathing and a soft blink;', 'Natural breathing and a soft blink while holding the item;') }
  const transport = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'completed', output_text: JSON.stringify(heldPlan) }))
  const provider = new OpenAIKlingMotionPromptProvider({ apiKey: 'fixture-secret', model: 'fixture-model' }, transport as typeof fetch)
  const result = await provider.generate('The presenter holds the product in one hand.')
  expect(result.prompt).toContain(KLING_PRODUCT_GRIP)
  expect(result.prompt.split(/\s+/u).length).toBeLessThanOrEqual(45)
  expect(transport).toHaveBeenCalledTimes(1)
 })

 it('enforces the required relaxed-mouth phrase if the model omits it', async () => {
  const invalidPlan = { ...plan, prompt: prompt.replace(KLING_RESTING_MOUTH, 'a relaxed neutral expression') }
  const transport = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'completed', output_text: JSON.stringify(invalidPlan) }))
  const provider = new OpenAIKlingMotionPromptProvider({ apiKey: 'fixture-secret', model: 'fixture-model' }, transport as typeof fetch)
  const result = await provider.generate('A creator sits at a desk.')
  expect(result.prompt).toContain(KLING_RESTING_MOUTH)
 })
})

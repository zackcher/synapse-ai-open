import { ProjectInputSchema } from '../project/project.schema'
import type { ProjectInput } from '../project/project.types'
import { ThinkerOutputSchema, ThinkerOutputJsonSchema } from './thinker.schema'
import type { ThinkerOutput } from './thinker.types'
import { buildThinkerSystemPrompt } from './thinker.system-prompt'
import { validateScriptTiming } from './thinker.utils'
import { DEFAULT_THINKER_MODEL } from '../../config/env.schema'

export type ThinkerInputImage = { type: 'input_image'; image_url: string; detail?: 'auto' | 'low' | 'high' }
type ThinkerInputText = { type: 'input_text'; text: string }
export type ThinkerResponsesRequest = {
 model: string
 instructions: string
 input: { role: 'user'; content: (ThinkerInputText | ThinkerInputImage)[] }[]
 reasoning: { effort: 'low' }
 max_output_tokens: number
 text: { format: { type: 'json_schema'; name: string; strict: true; schema: Record<string, unknown> } }
}
export type ThinkerServiceDependencies = {
 openai: { responses: { create(request: ThinkerResponsesRequest): Promise<unknown> } }
 model?: string
}
export type ThinkerRequestOptions = {
 correction?: string
 previousOutput?: unknown
 // Server-resolved references override direct URL inputs, including private R2 data URLs.
 refs?: ThinkerInputImage[]
}

export class ThinkerInvalidOutputError extends Error {
 readonly code = 'THINKER_INVALID_OUTPUT'
 constructor(readonly repairReason: string, readonly repairable = true) {
  super('The Thinker returned invalid creative JSON: ' + repairReason)
  this.name = 'ThinkerInvalidOutputError'
 }
}

function responseText(response: unknown): string {
 if (!response || typeof response !== 'object') {
  throw new ThinkerInvalidOutputError('Expected a Responses API result.')
 }
 const data = response as Record<string, unknown>
 if (data.status !== undefined && data.status !== 'completed') {
  throw new ThinkerInvalidOutputError('The Responses API result is not completed. Check the provider job before submitting another request.', false)
 }
 const output = Array.isArray(data.output) ? data.output : []
 const content = output.flatMap(item => {
  if (!item || typeof item !== 'object') return []
  const fields = item as Record<string, unknown>
  return Array.isArray(fields.content) ? fields.content : []
 })
 if (content.some(item => item && typeof item === 'object' && (item as Record<string, unknown>).type === 'refusal')) {
  throw new ThinkerInvalidOutputError('The model declined the creative request.', false)
 }
 if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text
 const text = content.flatMap(item => {
  if (!item || typeof item !== 'object') return []
  const fields = item as Record<string, unknown>
  return fields.type === 'output_text' && typeof fields.text === 'string' ? [fields.text] : []
 }).join('')
 if (!text.trim()) throw new ThinkerInvalidOutputError('No JSON text was returned.')
 return text
}

function priorText(output: unknown): string {
 if (typeof output === 'string') return output.slice(0, 20000)
 try { return responseText(output).slice(0, 20000) } catch { return '' }
}

export function buildThinkerRequest(
 input: ProjectInput,
 model: string,
 options: ThinkerRequestOptions = {},
): ThinkerResponsesRequest {
 const project = ProjectInputSchema.parse(input)
 if (!model.trim()) throw new Error('THINKER_MODEL must not be empty.')
 const directImages = [project.productImageUrl, ...(project.referenceImageUrls ?? [])]
  .filter((url): url is string => !!url)
  .map(image_url => ({ type: 'input_image' as const, image_url }))
 const references = options.refs ?? directImages
 const userInput = {
  project,
  ...(options.correction ? {
   correction: {
    instruction: 'Repair this one JSON object. Preserve the creative intent, product identity and all valid fields. Shorten or expand the spoken script when requested. Return the complete required JSON schema.',
    validation_issue: options.correction,
    previous_output: priorText(options.previousOutput),
   },
  } : {}),
 }
 return {
  model: model.trim(),
  instructions: buildThinkerSystemPrompt(project),
  input: [{ role: 'user', content: [
   { type: 'input_text', text: JSON.stringify(userInput) },
   ...references,
  ] }],
  reasoning: { effort: 'low' },
  max_output_tokens: 6000,
  text: { format: {
   type: 'json_schema', name: 'synapse_thinker_v1', strict: true,
   schema: ThinkerOutputJsonSchema,
  } },
 }
}

export function parseThinkerResponse(response: unknown, input: ProjectInput): ThinkerOutput {
 const project = ProjectInputSchema.parse(input)
 const text = responseText(response)
 let parsed: unknown
 try { parsed = JSON.parse(text) } catch {
  throw new ThinkerInvalidOutputError('The response must be one valid JSON object without code fences or surrounding prose.')
 }
 const result = ThinkerOutputSchema.safeParse(parsed)
 if (!result.success) {
  const issues = result.error.issues.slice(0, 6).map(issue => issue.path.join('.') + ': ' + issue.message)
  throw new ThinkerInvalidOutputError(issues.join('; ').slice(0, 1000))
 }
 const output = result.data
 if (output.audio_track.language !== project.language ||
     output.audio_track.target_duration_seconds !== project.duration ||
     output.generation_constraints.aspect_ratio !== project.format) {
  throw new ThinkerInvalidOutputError('Output language, target duration and aspect ratio must match the project input.')
 }
 if ((project.productImageUrl || project.referenceImageUrls?.length) &&
     !output.generation_constraints.preserve_product_identity) {
  throw new ThinkerInvalidOutputError('Product identity must be preserved when product/reference images are provided.')
 }
 const timing = validateScriptTiming(output)
 if (!timing.valid) {
  throw new ThinkerInvalidOutputError(
   'The spoken script has ' + timing.actualWordCount + ' words; use ' +
   timing.range.minWords + '–' + timing.range.maxWords + ' words (target ' +
   timing.range.targetWords + ') for the selected language and duration.',
  )
 }
 return {
  ...output,
  audio_track: { ...output.audio_track, estimated_word_count: timing.actualWordCount },
 }
}

export function createThinkerService(deps: ThinkerServiceDependencies) {
 const model = deps.model ?? DEFAULT_THINKER_MODEL
 return {
  async generate(input: ProjectInput): Promise<ThinkerOutput> {
   const project = ProjectInputSchema.parse(input)
   const response = await deps.openai.responses.create(buildThinkerRequest(project, model))
   try { return parseThinkerResponse(response, project) } catch (error) {
    if (!(error instanceof ThinkerInvalidOutputError) || !error.repairable) throw error
    // A single combined schema/timing repair. API/transport errors are never retried here.
    const repaired = await deps.openai.responses.create(buildThinkerRequest(project, model, {
     correction: error.repairReason, previousOutput: response,
    }))
    return parseThinkerResponse(repaired, project)
   }
  },
 }
}

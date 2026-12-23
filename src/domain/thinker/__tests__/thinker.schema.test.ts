import { describe, expect, it } from 'vitest'
import { ProjectInputSchema } from '../../project/project.schema'
import { ThinkerOutputJsonSchema, ThinkerOutputSchema } from '../thinker.schema'

const validOutput = () => ({
  version: '1.0',
  creative_direction: {
    concept: 'A relaxed home introduction to an everyday serum.',
    hook: 'A small addition to a morning routine.',
    visual_style: 'Moroccan Natural UGC with realistic skin texture.',
    presenter_direction: 'Woman making direct eye contact with slightly parted lips and naturally shaded teeth.',
    environment_direction: 'Ordinary contemporary Moroccan home, clean and lived-in.',
    camera_direction: 'Eye-level medium close-up with crisp face focus.',
    lighting_direction: 'Soft daylight and believable gentle shadows.'
  },
  visual_track: {
    image_prompt: 'A realistic everyday North African woman in contemporary clothing naturally holding the serum at chest height, slightly parted lips with a subtle hint of naturally shaded teeth, direct eye contact, eye-level medium close-up in an ordinary Moroccan home. Soft daylight reveals natural skin texture, subtle background depth and plausible fingers. Vertical 9:16 UGC composition.',
    kling_motion_prompt: 'Natural breathing and blinking, minimal nods; preserve face, product and hands. No warping, deformation, mutation, morphing or zooms.'
  },
  audio_track: {
    video_script: 'هذا السيروم دخل لروتيني اليومي كنستعملو براحة وفوقت قصير القارورة سهلة فالاستخدام وحبيت نشارك معاكم كيفاش كنقدمو بطريقة بسيطة فالدّار اليوم',
    estimated_word_count: 20,
    target_duration_seconds: 10,
    language: 'ar-MA'
  },
  generation_constraints: {
    aspect_ratio: '9:16',
    natural_slightly_parted_lips_start_frame: true,
    preserve_product_identity: true,
    avoid_luxury_staging: true
  }
})

describe('strict Thinker output', () => {
  it('accepts a complete valid object', () => {
    expect(ThinkerOutputSchema.safeParse(validOutput()).success).toBe(true)
  })
  it('rejects a motion prompt over 500 characters', () => {
    const output = validOutput()
    output.visual_track.kling_motion_prompt = 'x'.repeat(501)
    expect(ThinkerOutputSchema.safeParse(output).success).toBe(false)
  })
  it('requires a literal true natural-teeth reference constraint', () => {
    const output = validOutput()
    output.generation_constraints.natural_slightly_parted_lips_start_frame = false
    expect(ThinkerOutputSchema.safeParse(output).success).toBe(false)
  })
  it('requires a literal true avoid-luxury constraint', () => {
    const output = validOutput()
    output.generation_constraints.avoid_luxury_staging = false
    expect(ThinkerOutputSchema.safeParse(output).success).toBe(false)
  })
  it('rejects unsupported language', () => {
    const output = validOutput()
    output.audio_track.language = 'es'
    expect(ThinkerOutputSchema.safeParse(output).success).toBe(false)
  })
  it('rejects unsupported aspect ratio', () => {
    const output = validOutput()
    output.generation_constraints.aspect_ratio = '2:3'
    expect(ThinkerOutputSchema.safeParse(output).success).toBe(false)
  })
  it('rejects an invalid duration', () => {
    const output = validOutput()
    output.audio_track.target_duration_seconds = 8
    expect(ThinkerOutputSchema.safeParse(output).success).toBe(false)
  })
  it('rejects extra keys at the root and in nested tracks', () => {
    expect(ThinkerOutputSchema.safeParse({ ...validOutput(), extra: true }).success).toBe(false)
    const output = validOutput()
    expect(ThinkerOutputSchema.safeParse({
      ...output, visual_track: { ...output.visual_track, provider_payload: {} }
    }).success).toBe(false)
  })
  it('rejects underspecified image prompts and invalid word counts', () => {
    const output = validOutput()
    output.visual_track.image_prompt = 'A woman holds a bottle.'
    expect(ThinkerOutputSchema.safeParse(output).success).toBe(false)
    const invalidCount = validOutput()
    invalidCount.audio_track.estimated_word_count = 0
    expect(ThinkerOutputSchema.safeParse(invalidCount).success).toBe(false)
  })
  it('exports a strict schema with every field required for Responses', () => {
    expect(ThinkerOutputJsonSchema).not.toHaveProperty('$schema')
    expect(ThinkerOutputJsonSchema.additionalProperties).toBe(false)
    expect(ThinkerOutputJsonSchema.required).toContain('visual_track')
    const properties = ThinkerOutputJsonSchema.properties!
    expect(properties.audio_track).toHaveProperty('additionalProperties', false)
  })
})

describe('strict project input', () => {
  const input = {
    product: 'Premium facial serum',
    goal: 'Create an authentic UGC ad that introduces the serum naturally',
    format: '9:16', duration: 10, language: 'ar-MA'
  }
  it('accepts the requested brief and optional references', () => {
    expect(ProjectInputSchema.safeParse({
      ...input, targetAudience: 'Women 20-40', creatorGender: 'woman',
      environment: 'home', productImageUrl: 'https://example.com/product.png',
      referenceImageUrls: ['https://example.com/reference.png']
    }).success).toBe(true)
  })
  it('rejects unknown fields and more than five references', () => {
    expect(ProjectInputSchema.safeParse({ ...input, secret: 'x' }).success).toBe(false)
    expect(ProjectInputSchema.safeParse({
      ...input, referenceImageUrls: Array(6).fill('https://example.com/ref.png')
    }).success).toBe(false)
  })
  it('enforces product/goal length and supported enum values', () => {
    for (const bad of [
      { product: 'x' }, { product: 'x'.repeat(1001) },
      { goal: 'x' }, { goal: 'x'.repeat(501) }, { format: '2:3' },
      { language: 'es' }, { duration: 30 }
    ]) expect(ProjectInputSchema.safeParse({ ...input, ...bad }).success).toBe(false)
  })
})

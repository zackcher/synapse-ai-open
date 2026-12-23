import { describe, expect, it } from 'vitest'
import type { ProjectInput } from '../../project/project.types'
import type { ThinkerOutput } from '../thinker.types'
import { buildThinkerSystemPrompt } from '../thinker.system-prompt'
import {
  countScriptWords, getAspectRatioDescription, getScriptWordRange, validateScriptTiming
} from '../thinker.utils'

const timingOutput = (script: string): ThinkerOutput => ({
  version: '1.0',
  creative_direction: {
    concept: 'Routine', hook: 'An everyday introduction', visual_style: 'Natural UGC',
    presenter_direction: 'Closed lips', environment_direction: 'Home',
    camera_direction: 'Eye-level', lighting_direction: 'Daylight'
  },
  visual_track: {
    image_prompt: 'A detailed execution-ready natural UGC image prompt. '.repeat(4),
    kling_motion_prompt: 'Subtle natural breathing and blinking; stable background.'
  },
  audio_track: {
    video_script: script, estimated_word_count: 20,
    target_duration_seconds: 10, language: 'ar-MA'
  },
  generation_constraints: {
    aspect_ratio: '9:16', natural_slightly_parted_lips_start_frame: true,
    preserve_product_identity: false, avoid_luxury_staging: true
  }
})

describe('UGC script timing', () => {
  it('targets 22 words for ten seconds of English', () => {
    expect(getScriptWordRange('en', 10)).toEqual({ minWords: 19, targetWords: 22, maxWords: 25 })
  })
  it('targets 20 words for ten seconds of Moroccan Darija', () => {
    expect(getScriptWordRange('ar-MA', 10)).toEqual({ minWords: 17, targetWords: 20, maxWords: 23 })
  })
  it('uses the specified French and Modern Standard Arabic targets', () => {
    expect(getScriptWordRange('fr', 10).targetWords).toBe(21)
    expect(getScriptWordRange('ar', 10).targetWords).toBe(18)
  })
  it('counts Arabic/Darija words using whitespace, including newlines', () => {
    expect(countScriptWords('  هاد السيروم\nكنقدمو ليكم\tبطريقة طبيعية  ')).toBe(6)
    expect(countScriptWords(' \n\t ')).toBe(0)
  })
  it('rejects a clearly too-long script using actual count, not its estimate', () => {
    const result = validateScriptTiming(timingOutput(Array(80).fill('كلمة').join(' ')))
    expect(result.valid).toBe(false)
    expect(result.actualWordCount).toBe(80)
    expect(result.reason).toContain('17–23')
  })
  it('accepts an appropriate script at both range boundaries', () => {
    for (const words of [17, 20, 23]) {
      const result = validateScriptTiming(timingOutput(Array(words).fill('كلمة').join(' ')))
      expect(result.valid).toBe(true)
      expect(result.actualWordCount).toBe(words)
      expect(result.reason).toBeUndefined()
    }
  })
  it('rejects an overly short script', () => {
    expect(validateScriptTiming(timingOutput('كلمة واحدة')).valid).toBe(false)
  })
})

describe('aspect ratio descriptions and locked prompt', () => {
  it('describes every supported composition', () => {
    expect(getAspectRatioDescription('9:16')).toBe('vertical mobile-first portrait')
    expect(getAspectRatioDescription('1:1')).toBe('square social composition')
    expect(getAspectRatioDescription('4:5')).toBe('portrait social-feed composition')
    expect(getAspectRatioDescription('16:9')).toBe('wide landscape composition')
  })
  const input: ProjectInput = {
    product: 'Facial serum', goal: 'Natural product introduction',
    format: '9:16', duration: 10, language: 'ar-MA'
  }
  it('includes calculated timing and the fixed reference-frame rules', () => {
    const prompt = buildThinkerSystemPrompt(input)
    expect(prompt).toContain('Synapse Creative Director')
    expect(prompt).toContain('MOROCCAN NATURAL UGC')
    expect(prompt).toContain('slightly parted lips showing a subtle, natural hint of realistic, softly shaded teeth (never overly bright or glowing white)')
    expect(prompt).toContain('targetWords=20, minWords=17, maxWords=23')
    expect(prompt).toContain('Sony A7S III')
    expect(prompt).toContain('natural Moroccan Darija')
    expect(prompt).toContain('Selected aspect ratio: 9:16')
    expect(prompt).toContain('traditional clothing is allowed only when explicitly requested')
  })
  it('requires product preservation when a visual reference is provided', () => {
    const prompt = buildThinkerSystemPrompt({
      ...input, productImageUrl: 'https://example.com/serum.png'
    })
    expect(prompt).toContain('Preserve product identity, package geometry, label layout, color and proportions')
    expect(prompt).toContain('preserve_product_identity to true')
  })
})

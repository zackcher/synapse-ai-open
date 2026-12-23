import type {
  ProjectDuration,
  ProjectFormat,
  ProjectLanguage
} from '../project/project.types'
import type { ThinkerOutput } from './thinker.types'

export type ScriptWordRange = {
  minWords: number
  targetWords: number
  maxWords: number
}

export type ScriptTimingResult = {
  valid: boolean
  actualWordCount: number
  range: ScriptWordRange
  reason?: string
}

// Creative generation targets, not universal linguistic speaking-speed claims.
const wordsPerSecond: Record<ProjectLanguage, number> = {
  en: 2.2,
  fr: 2.1,
  ar: 1.8,
  'ar-MA': 2.0
}

export function getScriptWordRange(
  language: ProjectLanguage,
  duration: ProjectDuration
): ScriptWordRange {
  const targetWords = Math.round(wordsPerSecond[language] * duration)
  return {
    minWords: Math.ceil(targetWords * 0.85),
    targetWords,
    maxWords: Math.floor(targetWords * 1.15)
  }
}

// Whitespace tokenization also handles Arabic/Darija without NLP dependencies.
export function countScriptWords(script: string): number {
  const trimmed = script.trim()
  return trimmed ? trimmed.split(/\s+/u).length : 0
}

export function validateScriptTiming(output: ThinkerOutput): ScriptTimingResult {
  const { language, target_duration_seconds, video_script } = output.audio_track
  const range = getScriptWordRange(language, target_duration_seconds)
  const actualWordCount = countScriptWords(video_script)
  const valid = actualWordCount >= range.minWords && actualWordCount <= range.maxWords
  return {
    valid,
    actualWordCount,
    range,
    ...(valid ? {} : {
      reason: `The script has ${actualWordCount} words; use ${range.minWords}–${range.maxWords} words (target ${range.targetWords}) for ${target_duration_seconds} seconds in ${language}.`
    })
  }
}

const aspectRatioDescriptions: Record<ProjectFormat, string> = {
  '9:16': 'vertical mobile-first portrait',
  '1:1': 'square social composition',
  '4:5': 'portrait social-feed composition',
  '16:9': 'wide landscape composition'
}

export function getAspectRatioDescription(format: ProjectFormat): string {
  return aspectRatioDescriptions[format]
}

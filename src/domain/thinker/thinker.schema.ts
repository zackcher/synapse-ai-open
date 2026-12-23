import { z } from 'zod'
import {
  ProjectDurationSchema,
  ProjectFormatSchema,
  ProjectLanguageSchema
} from '../project/project.schema'

const direction = (max: number) => z.string().trim().min(1).max(max)

export const ThinkerOutputSchema = z.object({
  version: z.literal('1.0'),
  creative_direction: z.object({
    concept: direction(1000),
    hook: direction(500),
    visual_style: direction(1000),
    presenter_direction: direction(1200),
    environment_direction: direction(1200),
    camera_direction: direction(1000),
    lighting_direction: direction(1000)
  }).strict(),
  visual_track: z.object({
    image_prompt: z.string().trim().min(150).max(5000),
    kling_motion_prompt: z.string().trim().min(20).max(500)
  }).strict(),
  audio_track: z.object({
    video_script: z.string().trim().min(1).max(1000),
    estimated_word_count: z.number().int().positive(),
    target_duration_seconds: ProjectDurationSchema,
    language: ProjectLanguageSchema
  }).strict(),
  generation_constraints: z.object({
    aspect_ratio: ProjectFormatSchema,
    natural_slightly_parted_lips_start_frame: z.literal(true),
    preserve_product_identity: z.boolean(),
    avoid_luxury_staging: z.literal(true)
  }).strict()
}).strict()

// OpenAI's strict JSON schema format does not need the JSON Schema dialect URI.
const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(ThinkerOutputSchema)
export const ThinkerOutputJsonSchema = jsonSchema

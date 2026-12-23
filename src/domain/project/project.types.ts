import type { z } from 'zod'
import type {
  ProjectDurationSchema,
  ProjectFormatSchema,
  ProjectInputSchema,
  ProjectLanguageSchema
} from './project.schema'

export type ProjectFormat = z.infer<typeof ProjectFormatSchema>
export type ProjectLanguage = z.infer<typeof ProjectLanguageSchema>
export type ProjectDuration = z.infer<typeof ProjectDurationSchema>
export type ProjectInput = z.infer<typeof ProjectInputSchema>

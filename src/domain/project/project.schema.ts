import { z } from 'zod'

export const ProjectFormatSchema = z.enum(['9:16', '1:1', '4:5', '16:9'])
export const ProjectLanguageSchema = z.enum(['ar-MA', 'ar', 'en', 'fr'])
export const ProjectDurationSchema = z.union([z.literal(5), z.literal(10), z.literal(15)])

const imageUrl = z.string().url().max(2048)

export const ProjectInputSchema = z.object({
  product: z.string().trim().min(2).max(1000),
  goal: z.string().trim().min(2).max(500),
  format: ProjectFormatSchema,
  duration: ProjectDurationSchema,
  language: ProjectLanguageSchema,
  targetAudience: z.string().trim().max(300).optional(),
  creatorGender: z.enum(['man', 'woman']).optional(),
  environment: z.enum(['home', 'bedroom', 'living-room', 'workspace', 'bathroom']).optional(),
  additionalDirection: z.string().trim().max(1500).optional(),
  productImageUrl: imageUrl.optional(),
  referenceImageUrls: z.array(imageUrl).max(5).optional()
}).strict()

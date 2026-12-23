import type { ImageFormat } from './image'
import type { ProjectInput, ProjectLanguage, ProjectDuration } from '../domain/project/project.types'
import type { ThinkerOutput as StrictThinkerOutput } from '../domain/thinker/thinker.types'
export type Phase1Brief = {
 productName: string; productDescription: string; creativeRequest: string
 goal: string; audience: string; language: ProjectLanguage; format: ImageFormat
 productIds: string[]; referenceIds: string[]; presenterStyle: string; duration: ProjectDuration
 creatorGender?: ProjectInput['creatorGender']; environment?: ProjectInput['environment']
}
export type ThinkerOutput = {
 concept: { title: string; direction: string; visual_style: string; composition: string; lighting: string; camera: string }
 image_prompt: string; product_requirements: string[]; reference_instructions: string[]
}
export type Phase1Project = { id: string; name: string; brief: Phase1Brief; latestThinkerId: string | null; editablePrompt?: string; promptSourceId?: string; createdAt: string; updatedAt: string }
export type Phase1Generation = {
 id: string; projectId: string; type: 'thinker' | 'image'
 status: 'queued' | 'running' | 'ready' | 'failed' | 'needs_review'
 stage: string; error: string | null; brief: Phase1Brief; prompt: string
 concept: ThinkerOutput | null; thinkerOutput?: StrictThinkerOutput; thinkerModel: string; imageModel: string
 assetId: string | null; width?: number; height?: number; createdAt: string; updatedAt: string; parentId?: string
}
export type Phase1State = {
 projects: Phase1Project[]; generations: Phase1Generation[]; configured: boolean; enabled: boolean
 models: { thinker: string; image: string }; maxUploadBytes: number
}
export type ThinkerRequest = {
 projectId?: string; requestId: string; brief: Phase1Brief; input?: ProjectInput
 action: 'create' | 'improve' | 'regenerate'; prompt?: string; parentId?: string
}
export type GenerateImageRequest = {
 projectId: string; requestId: string; prompt: string; format: ImageFormat
 productIds: string[]; referenceIds: string[]; parentId?: string; action: 'generate' | 'regenerate' | 'variation'
}
export const EMPTY_PHASE1_BRIEF: Phase1Brief = {
 productName: '', productDescription: '', creativeRequest: '', goal: 'Product advertising',
 audience: '', language: 'en', format: 'portrait', productIds: [], referenceIds: [], presenterStyle: '', duration: 15
}
export type SavePhase1ProjectRequest = { projectId?: string; brief: Phase1Brief }
export type SavePhase1PromptRequest = { generationId: string; prompt: string }

/** Adapt saved legacy briefs while keeping the new domain input typed. */
export function normalizePhase1Brief(value: Phase1Brief): Phase1Brief {
 const languages: Record<string, ProjectLanguage> = { English: 'en', French: 'fr', Arabic: 'ar', Darija: 'ar-MA', 'ar-MA': 'ar-MA', ar: 'ar', en: 'en', fr: 'fr' }
 return { ...EMPTY_PHASE1_BRIEF, ...value, language: languages[value.language] || 'en', duration: [5,10,15].includes(value.duration) ? value.duration : 15 }
}
/** URLs, when supplied server-side, must already be checked against owned R2 assets. */
export function projectInputFromBrief(brief: Phase1Brief, media: Pick<ProjectInput, 'productImageUrl' | 'referenceImageUrls'> = {}): ProjectInput {
 const formats: Record<ImageFormat, ProjectInput['format']> = { story: '9:16', square: '1:1', portrait: '4:5', landscape: '16:9' }
 const product = [brief.productName.trim(),brief.productDescription.trim()].filter(Boolean).join('\n') || brief.creativeRequest.trim()
 const additionalDirection = [brief.creativeRequest.trim(),brief.presenterStyle.trim() ? 'Presenter direction: '+brief.presenterStyle.trim() : ''].filter(Boolean).join('\n')
 return { product, goal: brief.goal, format: formats[brief.format], duration: brief.duration, language: brief.language,
  ...(brief.audience.trim() ? { targetAudience: brief.audience.trim() } : {}),
  ...(brief.creatorGender ? { creatorGender: brief.creatorGender } : {}),
  ...(brief.environment ? { environment: brief.environment } : {}),
  ...(additionalDirection ? { additionalDirection } : {}), ...media
 }
}

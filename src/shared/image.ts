export const IMAGE_FORMATS = [
  { id: 'portrait', label: 'Instagram portrait', ratio: '4:5', width: 1080, height: 1350, providerSize: '1024x1536' },
  { id: 'square', label: 'Instagram square', ratio: '1:1', width: 1080, height: 1080, providerSize: '1024x1024' },
  { id: 'story', label: 'Story / Reel', ratio: '9:16', width: 1080, height: 1920, providerSize: '1024x1536' },
  { id: 'landscape', label: 'Web landscape', ratio: '16:9', width: 1920, height: 1080, providerSize: '1536x1024' }
] as const
export type ImageFormat = typeof IMAGE_FORMATS[number]['id']
export type ImageRequest = { requestId: string; projectId: string; prompt: string; model: string; format: ImageFormat; referenceIds: string[]; productIds: string[] }
export type ImageJob = ImageRequest & { exportMode?: 'browser-fit'; id: string; status: 'queued' | 'running' | 'ready' | 'failed' | 'interrupted'; stage: string; error: string | null; assetId: string | null; exportAssetId: string | null; generatedWidth?: number; generatedHeight?: number; createdAt: string; updatedAt: string }
export type ImageStudioState = { maxUploadBytes?: number; jobs: ImageJob[]; models: { id: string; label: string }[]; enabled: boolean; configured: boolean }

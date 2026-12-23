export type UgcStep = 'Product' | 'Configure' | 'Generate' | 'Review'
export type UgcStyle = 'Product spotlight' | 'Problem → solution' | 'Everyday routine'
export type UgcLanguage = 'English' | 'French' | 'Arabic' | 'Spanish'
export type PresenterId = 'mira' | 'noah' | 'aya'
export const PRESENTERS: { id: PresenterId; name: string; description: string; prompt: string }[] = [
  { id: 'mira', name: 'Mira', description: 'Warm, direct, modern', prompt: 'Original synthetic adult presenter, warm direct-to-camera delivery, contemporary neutral wardrobe; fictional person, no resemblance to a real individual.' },
  { id: 'noah', name: 'Noah', description: 'Bright, energetic, clear', prompt: 'Original synthetic adult presenter, upbeat direct-to-camera delivery, casual neutral wardrobe; fictional person, no resemblance to a real individual.' },
  { id: 'aya', name: 'Aya', description: 'Calm, thoughtful, elegant', prompt: 'Original synthetic adult presenter, calm direct-to-camera delivery, elegant neutral wardrobe; fictional person, no resemblance to a real individual.' }
]
export type CaptionCue = { text: string; start: number; end: number }
export type CreativeHandoff = { agent: 'Creative strategist' | 'Art director' | 'Video editor' | 'Quality reviewer'; to: string; briefId: string; status: 'complete' | 'waiting' | 'needs_review'; summary: string; decisions: string[] }
export type CreativeBrief = { id: string; product: string; facts: string[]; offer: string; cta: string; concept: string; composition: string; typography: string; pacing: string; sound: string }
export type CreativeWorkflow = { brief: CreativeBrief; handoffs: CreativeHandoff[]; findings: { level: 'pass' | 'review'; text: string }[] }
export type UgcScene = {
  captions?: CaptionCue[]; sourceIn?: number;
  index: number; start: number; duration: 5; title: string; narration: string; visualPrompt: string;
  overlay: string; referenceAssetId: string | null; clipPath: string | null; transcript: string | null;
  status: 'draft' | 'reference' | 'queued' | 'running' | 'ready' | 'failed'; error: string | null;
  providerTaskId: string | null; fingerprint: string | null
}
export type UgcProject = {
  sample?: boolean; creative?: CreativeWorkflow;
  id: string; productImageId: string | null; productName: string; facts: string[]; price: string; offer: string; cta: string;
  factsConfirmed: boolean; presenterId: PresenterId; style: UgcStyle; language: UgcLanguage;
  step: UgcStep; scenes: UgcScene[]; presenterAssetId: string | null; presenterFingerprint: string | null;
  videoWidth?: number; videoHeight?: number; videoPath: string | null; videoFingerprint: string | null; updatedAt: string
}
export type UgcJob = { kind?: 'script' | 'video';
  id: string; projectId: string; status: 'running' | 'ready' | 'failed' | 'needs_review'; stage: string;
  error: string | null; sceneIndex: number | null; startedAt: string; updatedAt: string; finishedAt: string | null
}
export type UgcSnapshot = { capabilities?: { backend: 'cloudflare'; languages: UgcLanguage[]; sceneRegeneration: boolean; captions: boolean; offerOverlay: boolean; scriptAsync: boolean; maxUploadBytes: number }; project: UgcProject; job: UgcJob | null; generationEnabled: boolean; hasTextKey: boolean; hasImageKey: boolean; hasVideoKey: boolean; models: { script: string; image: string; video: string } }

export function blankUgc(id: string): UgcProject {
  return { id, productImageId: null, productName: '', facts: ['', '', ''], price: '', offer: '', cta: '', factsConfirmed: false,
    presenterId: 'mira', style: 'Product spotlight', language: 'English', step: 'Product', scenes: [],
    presenterAssetId: null, presenterFingerprint: null, videoPath: null, videoFingerprint: null, updatedAt: new Date().toISOString() }
}

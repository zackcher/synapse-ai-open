import type { VideoGenerationProvider, VideoGenerationRequest, VideoGenerationResult } from '../video-generation.provider'

function taskIdentifier(request: VideoGenerationRequest): string {
 const value = JSON.stringify({
  firstFrameUrl: request.firstFrameUrl,
  motionPrompt: request.motionPrompt,
  audioUrl: request.audioUrl ?? null,
  durationSeconds: request.durationSeconds,
  aspectRatio: request.aspectRatio,
 })
 let hash = 2166136261
 for (let index = 0; index < value.length; index++) {
  hash = Math.imul(hash ^ value.charCodeAt(index), 16777619)
 }
 return 'mock-video-' + (hash >>> 0).toString(16).padStart(8, '0')
}

// Only in-memory mock tasks. The URL is a marker, never a generated video asset.
export class MockVideoGenerationProvider implements VideoGenerationProvider {
 private readonly tasks = new Set<string>()

 async generate(request: VideoGenerationRequest): Promise<VideoGenerationResult> {
  if (!request.firstFrameUrl.trim() || !request.motionPrompt.trim()) {
   throw new Error('A first frame and motion prompt are required for mock video.')
  }
  if (!Number.isFinite(request.durationSeconds) || request.durationSeconds <= 0) {
   throw new Error('Mock video duration must be positive.')
  }
  const taskId = taskIdentifier(request)
  this.tasks.add(taskId)
  return { taskId, status: 'queued' }
 }

 async getStatus(taskId: string): Promise<VideoGenerationResult> {
  if (!this.tasks.has(taskId)) return { taskId, status: 'failed' }
  return { taskId, status: 'completed', videoUrl: 'mock://video/' + taskId + '.mp4' }
 }
}
export const createMockVideoGenerationProvider = (): VideoGenerationProvider => new MockVideoGenerationProvider()

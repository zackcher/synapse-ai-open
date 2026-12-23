import type { VoiceoverProvider, VoiceoverRequest, VoiceoverResult } from '../voiceover.provider'

// Fake timing and a visibly mock URL. This class has no network/API dependency.
export class MockVoiceoverProvider implements VoiceoverProvider {
 async generate(request: VoiceoverRequest): Promise<VoiceoverResult> {
  const words = request.script.trim().split(/\s+/u).filter(Boolean)
  if (!words.length) throw new Error('A non-empty script is required for mock voiceover.')
  return {
   audioUrl: 'mock://voiceover/audio.mp3',
   durationSeconds: words.length * 0.5,
   wordTimestamps: words.map((word, index) => ({
    word, start: index * 0.5, end: (index + 1) * 0.5,
   })),
  }
 }
}
export const createMockVoiceoverProvider = (): VoiceoverProvider => new MockVoiceoverProvider()

import type { CreativeBrief, UgcScene } from '../shared/ugc'
import { snapRanges } from './vendor/open-edit/edl'
import { retime } from './vendor/open-edit/commands/retime-transcript'
import { probeFps, audioDurationOf, videoDurationOf } from './vendor/open-edit/probe'
export function createEditPlan(scenes: UgcScene[], brief?: CreativeBrief) {
  if (scenes.length !== 3 || scenes.some((s,i) => s.index !== i || s.start !== i*5 || s.duration !== 5 || !s.clipPath || s.status !== 'ready')) throw new Error('Three verified five-second scenes are required before rendering.')
  const fps = new Map(scenes.map(s => [String(s.index), probeFps(s.clipPath!)]))
  const ranges = snapRanges(scenes.map(s => ({ source: String(s.index), start: s.sourceIn || 0, end: (s.sourceIn || 0)+s.duration })), fps)
  for (const range of ranges) {
    const scene = scenes[Number(range.source)]
    if (videoDurationOf(scene.clipPath!) + 0.025 < range.end || audioDurationOf(scene.clipPath!) + 0.025 < range.end) throw new Error('A scene is shorter than its edit range.')
    if (!scene.captions?.length || scene.captions.some(c => !c.text.trim() || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.start < 0 || c.end <= c.start || c.end > range.end + 0.025)) throw new Error('Verified caption timing is required; scene-length estimates are not accepted.')
  }
  const transcript = retime(ranges, id => {
    const cues = scenes[Number(id)].captions!
    return { text: cues.map(c=>c.text).join(' '), chunks: cues.map(c=>({text:c.text,timestamp:[c.start,c.end],words:[{text:c.text,timestamp:[c.start,c.end]}]})) }
  })
  if (transcript.droppedAtEdges) throw new Error('A cut would drop speech. Adjust the edit before export.')
  return { version: 1, briefId: brief?.id, creativeDirection: brief, duration: 15, ranges, transcript, audio: { gainDb: 0, crossfadeSec: 0.04 }, overlays: scenes.map(s=>({start:s.start,end:s.start+s.duration,text:s.overlay})) }
}

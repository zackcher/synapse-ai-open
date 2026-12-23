import { createHash } from 'node:crypto'
import type { CreativeWorkflow, UgcProject } from '../shared/ugc'
export function creativeWorkflow(project: UgcProject, verified = false): CreativeWorkflow {
  const briefId = createHash('sha256').update(JSON.stringify([project.productName, project.facts, project.offer, project.price, project.cta, project.style, project.presenterId, project.language, project.scenes.map(s => [s.narration, s.visualPrompt])])).digest('hex').slice(0, 12)
  const concept = project.style === 'Everyday routine' ? 'A small upgrade to an everyday moment' : project.style === 'Problem → solution' ? 'Show the need. Make the benefit tangible.' : 'Let the product do the talking'
  const brief = { id: briefId, product: project.productName, facts: project.facts.filter(Boolean), offer: project.offer, cta: project.cta, concept,
    composition: 'Open on the product silhouette. Move closer for the confirmed benefit. Finish with a clean offer frame; keep the product visible.',
    typography: 'Clear white captions with a dark outline. Offer above the product, speech in the lower safe area. App fonts do not dictate the video.',
    pacing: 'Three deliberate beats: introduce 0–5s, demonstrate 5–10s, offer 10–15s. Straight picture cuts with 40ms audio fades.',
    sound: 'Keep the approved spoken performance in sync. Preserve natural scene audio; no unlicensed music. Mix at unity gain.' }
  const findings: CreativeWorkflow['findings'] = verified ? [
    { level: 'pass', text: 'Export checked: 15 seconds, 720 × 1280, H.264 video and AAC audio.' },
    { level: 'pass', text: 'Caption cues retimed with the cuts; exact offer and CTA composited from the shared brief.' },
    { level: 'review', text: project.sample ? 'Sample illustration and local synthetic speech. Replace with your product media before publishing.' : 'Review product likeness, lip sync and claims visually before publishing.' }
  ] : [{ level: 'review', text: 'Final media checks run after assembly. Product likeness and lip sync need your review.' }]
  return { brief, findings, handoffs: [
    { agent: 'Creative strategist', to: 'Art director', briefId, status: project.factsConfirmed ? 'complete' : 'waiting', summary: concept, decisions: ['Lead with one confirmed benefit: ' + (brief.facts[0] || 'confirm a product fact'), 'Close with the exact offer: ' + (project.offer || 'add an offer')] },
    { agent: 'Art director', to: 'Video editor', briefId, status: project.scenes.length ? 'complete' : 'waiting', summary: 'One product, three purposeful compositions.', decisions: [brief.composition, brief.typography] },
    { agent: 'Video editor', to: 'Quality reviewer', briefId, status: verified ? 'complete' : 'waiting', summary: 'Execute the structured 15-second edit plan.', decisions: [brief.pacing, brief.sound] },
    { agent: 'Quality reviewer', to: 'Customer', briefId, status: verified ? 'needs_review' : 'waiting', summary: verified ? 'Technical checks passed. Creative review is yours.' : 'Waiting for the assembled video.', decisions: findings.map(f => f.text) }
  ] }
}

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ffmpeg from 'ffmpeg-static'
import ffprobe from 'ffprobe-static'
import type { CreativeBrief, UgcScene } from '../shared/ugc'
import { createEditPlan } from './edit-plan'
import { buildGraph, inputSeeks, decideColour } from './vendor/open-edit/commands/apply-edl'
import { colourTagsOf, videoDurationOf, audioDurationOf } from './vendor/open-edit/probe'
import { filtergraph } from './vendor/open-edit/commands/mix-audio'

export function runMedia(file: string, args: string[], cwd?: string, timeoutMs = 300000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; const timer = setTimeout(() => child.kill(), timeoutMs)
    const collect = (chunk: Buffer) => { output = (output + String(chunk)).slice(-100000) }
    child.stdout.on('data', collect); child.stderr.on('data', collect)
    child.on('error', e => { clearTimeout(timer); reject(e) })
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(output) : reject(new Error('Media processing failed ('+code+'). '+output.slice(-1200))) })
  })
}
export async function probeMedia(path: string) {
  const out = await runMedia(ffprobe.path, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', path], undefined, 30000)
  const data = JSON.parse(out) as { format?: { duration?: string }; streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number }[] }
  return { duration: Number(data.format?.duration), video: data.streams?.find(s => s.codec_type === 'video'), audio: data.streams?.find(s => s.codec_type === 'audio') }
}
function assText(s: string) { return s.replace(/[{}\\]/g, '').replace(/\r?\n/g, ' ').slice(0, 180) }
function timestamp(seconds: number) { const cs=Math.round(seconds*100); return '0:'+String(Math.floor(cs/6000)).padStart(2,'0')+':'+String(Math.floor(cs/100)%60).padStart(2,'0')+'.'+String(cs%100).padStart(2,'0') }
export function captionsFile(scenes: UgcScene[], plan?: ReturnType<typeof createEditPlan>) {
  const header = '[Script Info]\nScriptType: v4.00+\nPlayResX: 720\nPlayResY: 1280\nWrapStyle: 0\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Offer,Arial,48,&H00FFFFFF,&H00FFFFFF,&H00202020,&H80000000,1,0,0,0,100,100,0,0,1,3,0,8,48,48,115,1\nStyle: Caption,Arial,38,&H00FFFFFF,&H00FFFFFF,&H00202020,&H80000000,0,0,0,0,100,100,0,0,1,3,0,2,48,48,155,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'
  const line = (start:number,end:number,style:string,text:string) => 'Dialogue: 0,'+timestamp(start)+','+timestamp(end)+','+style+',,0,0,0,,'+assText(text)
  const cues = plan ? plan.transcript.chunks.map(c => ({text:c.text,start:c.timestamp[0],end:c.timestamp[1]})) : scenes.flatMap(s => (s.captions || []).map(c=>({...c,start:c.start+s.start,end:c.end+s.start})))
  return header + scenes.map(s=>line(s.start,s.start+s.duration,'Offer',s.overlay)).concat(cues.map(c=>line(c.start,c.end,'Caption',c.text))).join('\n')+'\n'
}
export function hashContent(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
export async function renderUgc(root: string, jobId: string, scenes: UgcScene[], brief?: CreativeBrief) {
  if (!ffmpeg) throw new Error('FFmpeg is unavailable.')
  const plan = createEditPlan(scenes, brief)
  const folder = join(root, 'ugc-media', jobId)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'edit-plan.json'), JSON.stringify(plan, null, 2))
  writeFileSync(join(folder, 'captions.ass'), captionsFile(scenes, plan))
  const seeks = inputSeeks(plan.ranges)
  const colour = decideColour(scenes.map(s=>({id:String(s.index),colour:colourTagsOf(s.clipPath!)})))
  const cut = buildGraph(plan.ranges, seeks, {width:720,height:1280}, colour.tags, plan.audio.crossfadeSec)
  const mix = filtergraph({durationSec:15, tracks:[{path:'cut',atSec:0,role:'voice',gainDb:plan.audio.gainDb}]})
  const audioGraph = mix.graph.replace(/\[([a-z]\w*)\]/g, '[mix_$1]').replaceAll('[0:a]', cut.audioLabel+'asetpts=N/SR/TB,')
  writeFileSync(join(folder,'graph.txt'),cut.filter+';'+audioGraph+';'+cut.videoLabel+'fps=24,ass=captions.ass[outv]')
  const output = join(folder, 'synapse-ugc.mp4')
  const renderLog = await runMedia(ffmpeg, [
    '-hide_banner', '-y', ...scenes.flatMap((s,i) => ['-ss', String(seeks[i]), '-i', s.clipPath!]),
    '-filter_complex', cut.filter+';'+audioGraph+';'+cut.videoLabel+'fps=24,ass=captions.ass[outv]',
    '-map', '[outv]', '-map', '[mix_'+mix.out+']', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-t', '15', '-movflags', '+faststart', output
  ], folder, 600000)
  writeFileSync(join(folder,'render.log'),renderLog)
  const probe = await probeMedia(output)
  if (!probe.video || !probe.audio || probe.video.width !== 720 || probe.video.height !== 1280 || Math.abs(probe.duration - 15) > 0.1 || probe.video.codec_name !== 'h264' || probe.audio.codec_name !== 'aac') throw new Error('Rendered MP4 failed verification.')
  if (Math.abs(videoDurationOf(output)-audioDurationOf(output)) > 0.1) throw new Error('Export audio/video durations diverge: video='+videoDurationOf(output)+' audio='+audioDurationOf(output))
  if (readFileSync(output).length < 1024) throw new Error('Rendered MP4 is empty.')
  writeFileSync(join(folder,'verification.json'),JSON.stringify({ ...probe, captionCues:plan.transcript.chunks.length, droppedWords:plan.transcript.droppedAtEdges, audioVideoDrift:Math.abs(videoDurationOf(output)-audioDurationOf(output)) },null,2))
  return output
}

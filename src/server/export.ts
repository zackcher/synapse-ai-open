import { readFileSync } from 'node:fs'
import Papa from 'papaparse'
import type { Output } from '../shared/types'
import { Store } from './store'
export const escapeHTML = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
export function exportOutput(store: Store, output: Output, format: 'native' | 'json' | 'csv' | 'html'): { bytes: Buffer; extension: string } {
  if (format === 'json') return { bytes: Buffer.from(JSON.stringify(output, null, 2)), extension: 'json' }
  if (format === 'csv') {
    if (!output.decision) throw new Error('CSV export is available for decision tables. Original CSV files are included in project exports.')
    const d = output.decision
    const rows = d.jev ? d.input.options.map(o => ({ Option: o.name, 'Option probability': d.jev!.probabilities[o.id], Confidence: d.jev!.confidence })) : d.input.options.map(o => ({ Option: o.name, ...Object.fromEntries(d.input.criteria.map(c => [c.name, d.scores.find(s => s.optionId === o.id && s.criterionId === c.id)?.score ?? 'Unknown'])), 'Weighted total (0–10)': d.totals.find(t => t.optionId === o.id)?.total ?? 'Unknown' }))
    return { bytes: Buffer.from(Papa.unparse<Record<string, string | number>>(rows, { escapeFormulae: true })), extension: 'csv' }
  }
  if (format === 'native' && output.kind === 'image' && output.assetId) {
    const asset = store.require('assets', output.assetId)
    return { bytes: readFileSync(store.assetPath(asset.id)), extension: asset.mime.split('/')[1] }
  }
  if (format === 'native' && output.kind === 'decision') return { bytes: Buffer.from(JSON.stringify(output, null, 2)), extension: 'json' }
  const references = output.sources.length ? '\n\nSources\n' + [...new Map(output.sources.map(s => [s.url, s])).values()].map((s,i) => `${i + 1}. ${s.title}: ${s.url}`).join('\n') : ''
  if (format === 'html') {
    const image = output.assetId ? `<img style="max-width:100%" src="data:${store.require('assets', output.assetId).mime};base64,${readFileSync(store.assetPath(output.assetId)).toString('base64')}" alt="Exported output">` : ''
    const body = output.decision ? JSON.stringify(output.decision, null, 2) : output.content
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escapeHTML(output.title)}</title><style>body{max-width:960px;margin:48px auto;padding:24px;font:16px/1.7 Segoe UI,sans-serif;color:#172033}pre{white-space:pre-wrap;overflow-wrap:anywhere}a{color:#5147d9}</style></head><body><h1>${escapeHTML(output.title)}</h1>${image}<pre>${escapeHTML(body)}</pre>${output.sources.length ? '<h2>Sources</h2><ol>' + output.sources.map(s => `<li><a href="${escapeHTML(s.url)}">${escapeHTML(s.title)}</a></li>`).join('') + '</ol>' : ''}<footer>Synapse AI · ${escapeHTML(output.createdAt)} · ${escapeHTML(output.inputSnapshot.model)}</footer></body></html>`
    return { bytes: Buffer.from(html), extension: 'html' }
  }
  const extension = output.kind === 'code' ? (output.filename?.split('.').pop() || 'txt') : 'md'
  return { bytes: Buffer.from(output.content + references), extension }
}

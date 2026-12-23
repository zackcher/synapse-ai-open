import { useEffect, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { X, FileText, Image, Download, Copy, Pencil, Check, RotateCcw, ExternalLink } from 'lucide-react'
import type { Asset, Criterion, DecisionResult, Output, Task } from '../../shared/types'

import { api } from './api'
export { api }
export const date = (value: string) => new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  useEffect(() => {
    const prior = document.activeElement as HTMLElement | null
    const el = document.querySelector<HTMLElement>('[role="dialog"]')
    el?.querySelector<HTMLElement>('input,textarea,button')?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      if (e.key === 'Tab' && el) {
        const items = [...el.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,select,a[href]')]
        if (!items.length) return
        if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items.at(-1)?.focus() }
        else if (!e.shiftKey && document.activeElement === items.at(-1)) { e.preventDefault(); items[0]?.focus() }
      }
    }
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('keydown', key); prior?.focus() }
  }, [])
  return <div className="modal-shade" onMouseDown={e => e.target === e.currentTarget && close()}><section className="modal" role="dialog" aria-modal="true" aria-label={title}><header><h2>{title}</h2><button className="icon-button" onClick={close} aria-label="Close dialog"><X size={18}/></button></header>{children}</section></div>
}
export function AssetImage({ asset, className = '' }: { asset: Asset; className?: string }) {
  const [src, setSrc] = useState(''); const [error, setError] = useState('')
  useEffect(() => { let active = true; api.invoke('asset.preview', { id: asset.id, projectId: asset.projectId }).then(value => active && setSrc(value)).catch(e => active && setError(e.message)); return () => { active = false } }, [asset.id])
  return error ? <p className="error">{error}</p> : src ? <img className={className} src={src} alt={asset.name}/> : <span className="muted">Loading image…</span>
}
export function AssetPreview({ asset, close }: { asset: Asset; close: () => void }) {
  const [page, setPage] = useState(0)
  return <Modal title={asset.name} close={close}><div className="asset-preview"><p className="muted">{asset.mime} · {(asset.size / 1024).toFixed(1)} KB{asset.pages ? ` · ${asset.pages} pages` : ''}</p>{asset.kind === 'image' ? <AssetImage asset={asset}/> : asset.table ? <><p>{asset.table.rowCount.toLocaleString()} rows · {asset.table.headers.length} columns. All rows are included in the statistics below.</p><div className="table-scroll"><table><thead><tr>{asset.table.headers.map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{asset.table.rows.slice(page * 100, (page + 1) * 100).map((r,i) => <tr key={i}>{r.map((c,j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div><div className="row"><button disabled={!page} onClick={() => setPage(p => p-1)}>Previous</button><span>Rows {page*100+1}–{Math.min((page+1)*100,asset.table.rowCount)}</span><button disabled={(page+1)*100 >= asset.table.rowCount} onClick={() => setPage(p => p+1)}>Next</button></div><Stats asset={asset}/></> : <pre className="source-text">{asset.text}</pre>}</div></Modal>
}
export function Stats({ asset }: { asset: Asset }) {
  if (!asset.table) return null
  const fmt = (n: number | null) => n === null ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: 6 })
  return <div className="stats"><h3>{asset.name} · calculated locally</h3><p className="muted small">Statistics use all numeric cells. Blanks and non-numeric values are excluded from arithmetic and counted separately. Dates, currency symbols, and thousands separators are treated as text.</p><div className="table-scroll"><table><thead><tr>{['Column','Numeric','Missing','Text','Sum','Mean','Min','Max'].map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{asset.table.stats.map(s => <tr key={s.column}><td>{s.column}</td><td>{s.numericCount}</td><td>{s.missing}</td><td>{s.nonNumericCount}</td><td>{fmt(s.sum)}</td><td>{fmt(s.mean)}</td><td>{fmt(s.min)}</td><td>{fmt(s.max)}</td></tr>)}</tbody></table></div></div>
}
export function Markdown({ text }: { text: string }) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children }) => <a href={href} onClick={e => { e.preventDefault(); if (href) void api.invoke('link.open', { url: href }).catch(() => {}) }}>{children}<ExternalLink size={11}/></a>, img: ({ alt }) => <span className="muted">[External image: {alt || 'not loaded'}]</span> }}>{text}</ReactMarkdown></div>
}
function citationText(output: Output) {
  let text = output.content
  const valid = output.sources.filter(s => Number.isInteger(s.start) && Number.isInteger(s.end) && s.start! >= 0 && s.end! <= text.length && s.end! >= s.start!)
  for (const source of [...valid].sort((a,b) => b.start! - a.start!)) {
    const index = output.sources.indexOf(source) + 1
    text = text.slice(0,source.start) + ` [[${index}]](${source.url.replace(/[()\s]/g, encodeURIComponent)})` + text.slice(source.end)
  }
  return text
}
export function DecisionView({ value, onReweight, disabled }: { value: DecisionResult; onReweight: (criteria: Criterion[]) => void; disabled: boolean }) {
  const [criteria, setCriteria] = useState(value.input.criteria)
  useEffect(() => setCriteria(value.input.criteria), [value])
  const winner = value.input.options.find(o => o.id === value.recommendation)
  return <div className="decision-result"><div className="result-summary"><span className="eyebrow">{value.jev ? 'JEV DECISION' : 'WEIGHTED COMPARISON'}</span><h2>{value.insufficientEvidence ? 'More evidence is needed' : winner ? winner.name : 'No unique recommendation'}</h2><p>{value.jev ? 'Option probabilities describe Jev’s choice among these options. They are not probabilities of business success.' : 'Scores are model judgments on a 0–10 scale. Weighted totals and the recommendation are calculated by Synapse.'}</p>{value.jev && <span className="badge">Confidence: {(value.jev.confidence * 100).toFixed(1)}%</span>}</div><div className="table-scroll"><table><thead><tr><th>Option</th>{value.jev ? <th>Option probability</th> : <>{value.input.criteria.map(c => <th key={c.id}>{c.name}<small>weight {c.weight}</small></th>)}<th>Weighted total</th></>}</tr></thead><tbody>{value.input.options.map(o => <tr key={o.id} className={o.id === value.recommendation ? 'winner' : ''}><td><strong>{o.name}</strong>{o.id === value.recommendation && <Check size={14}/>}</td>{value.jev ? <td>{(value.jev.probabilities[o.id] * 100).toFixed(2)}%</td> : <>{value.input.criteria.map(c => { const s = value.scores.find(s => s.optionId === o.id && s.criterionId === c.id); return <td key={c.id} title={s?.evidence}>{s?.score ?? 'Unknown'}</td> })}<td><strong>{value.totals.find(t => t.optionId === o.id)?.total ?? 'Unknown'}</strong></td></>}</tr>)}</tbody></table></div>{value.jev && <p className="small muted">Insufficient-evidence option: {(value.jev.probabilities.insufficient_evidence * 100).toFixed(2)}% · Model: {value.jev.model}</p>}{!value.jev && <details><summary>Adjust weights without another API call</summary><div className="weight-fields">{criteria.map((c,i) => <label key={c.id}>{c.name}<input aria-label={`Weight for ${c.name}`} type="number" min="0" max="1000" step="0.1" value={c.weight} onChange={e => setCriteria(cs => cs.map((v,j) => i===j ? {...v, weight:Number(e.target.value)} : v))}/></label>)}</div><button disabled={disabled} onClick={() => onReweight(criteria)}>Recalculate & save version</button></details>}{value.explanation && <><h3>Model assessment</h3><Markdown text={value.explanation}/></>}<details><summary>Evidence and assumptions</summary>{value.input.options.map(o => <section key={o.id}><h4>{o.name}</h4><p className="preserve">{o.evidence || 'No option evidence supplied.'}</p>{value.scores.filter(s => s.optionId === o.id).map(s => <p key={s.criterionId}><strong>{value.input.criteria.find(c => c.id === s.criterionId)?.name}:</strong> {s.evidence}</p>)}</section>)}<h4>Assumptions supplied</h4><p>{value.input.assumptions || 'None supplied.'}</p></details></div>
}
export function OutputView({ output, assets, busy, act, refresh, toast, task }: { output: Output; assets: Asset[]; busy: boolean; act: (fn: () => Promise<unknown>) => Promise<void>; refresh: () => Promise<void>; toast: (s: string) => void; task: Task }) {
  const [editing, setEditing] = useState(false); const [content, setContent] = useState(output.content); const [filename, setFilename] = useState(output.filename || 'output.txt'); const [compare, setCompare] = useState(false)
  useEffect(() => { setEditing(false); setContent(output.content); setFilename(output.filename || 'output.txt') }, [output.id])
  const asset = assets.find(a => a.id === output.assetId)
  const reference = assets.find(a => task.attachmentIds.includes(a.id) && a.kind === 'image')
  const exportFile = (format: 'native'|'json'|'csv'|'html') => act(async () => { const path = await api.invoke('output.export', { id: output.id, format }); if (path) toast(`Exported to ${path}`) })
  return <article className={`output ${output.kind}`}><div className="output-toolbar"><span className="badge">{output.origin === 'provider' ? output.inputSnapshot.model : `${output.origin} version`}</span><span className="muted small">{date(output.createdAt)}</span><div className="spacer"/>{output.kind !== 'image' && output.kind !== 'decision' && <><button className="quiet" onClick={() => act(async () => { await navigator.clipboard.writeText(content); toast('Copied to clipboard') })}><Copy size={15}/>Copy</button><button className="quiet" disabled={busy} onClick={() => setEditing(!editing)}><Pencil size={15}/>{editing ? 'Read' : 'Edit'}</button></>}{output.kind === 'image' && reference && <button className="quiet" onClick={() => setCompare(v => !v)}>{compare ? 'Result only' : 'Compare input'}</button>}<button className="quiet" onClick={() => exportFile('native')}><Download size={15}/>Export</button><details className="export-menu"><summary aria-label="More export formats">···</summary><div><button onClick={() => exportFile('json')}>JSON with context</button><button onClick={() => exportFile('html')}>Standalone HTML</button>{output.decision && <button onClick={() => exportFile('csv')}>Comparison CSV</button>}</div></details></div>{output.kind === 'image' && asset ? <div className={`image-canvas ${compare ? 'split' : ''}`}>{compare && reference && <figure><AssetImage asset={reference}/><figcaption>Uploaded reference</figcaption></figure>}<figure><AssetImage asset={asset}/><figcaption>Generated result · {asset.mime.split('/')[1].toUpperCase()} · saved locally</figcaption></figure></div> : output.decision ? <DecisionView value={output.decision} disabled={busy} onReweight={criteria => act(async () => { await api.invoke('output.reweight', { id: output.id, criteria }); await refresh() })}/> : editing ? <div className="output-edit">{output.kind === 'code' && <label>Export filename<input value={filename} onChange={e => setFilename(e.target.value)}/></label>}<textarea aria-label="Edit output" className={output.kind === 'code' ? 'code-editor' : ''} value={content} onChange={e => setContent(e.target.value)}/><div className="row"><button className="primary" disabled={busy} onClick={() => act(async () => { await api.invoke('output.save', { id: output.id, content, filename: output.kind === 'code' ? filename : undefined }); await refresh(); setEditing(false); toast('Saved as a new version') })}><Check size={15}/>Save new version</button><button onClick={() => { setContent(output.content); setEditing(false) }}>Discard edits</button></div><p className="small muted">Manual edits preserve the previous version. Research citation positions are cleared on edited versions; the original remains available.</p></div> : output.kind === 'code' ? <><div className="code-label">{output.filename} · generated code, not executed</div><pre className="code-output"><code>{output.content}</code></pre></> : <div className="document"><Markdown text={citationText(output)}/></div>}{output.sources.length > 0 && <section className="sources"><h3>Research sources</h3>{output.sources.map((s,i) => <button key={`${s.url}-${i}`} onClick={() => act(() => api.invoke('link.open', { url: s.url }))}><span>{i+1}</span><div>{s.title}<small>{new URL(s.url).hostname}</small></div><ExternalLink size={14}/></button>)}</section>}<details className="provenance"><summary>Instructions and sources used for this version</summary><p className="preserve">{output.inputSnapshot.prompt}</p><p><strong>Project instructions:</strong> {output.inputSnapshot.instructions || 'None'}</p><p><strong>Goal:</strong> {output.inputSnapshot.goal || 'None'}</p><p><strong>References:</strong> {output.inputSnapshot.assetIds.map(id => assets.find(a => a.id===id)?.name || id).join(', ') || 'None'}</p><p><strong>Operation:</strong> {output.inputSnapshot.tool}</p></details></article>
}
export function FileChip({ asset, onOpen, onRemove }: { asset: Asset; onOpen: () => void; onRemove?: () => void }) { return <span className="file-chip"><button onClick={onOpen}>{asset.kind === 'image' ? <Image size={14}/> : <FileText size={14}/>}<span>{asset.name}</span></button>{onRemove && <button aria-label={`Remove ${asset.name}`} onClick={onRemove}><X size={13}/></button>}</span> }

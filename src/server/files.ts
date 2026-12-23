import Papa from 'papaparse'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { Asset, ColumnStats, TableData } from '../shared/types'
import { Store, id, now } from './store'

export const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TEXT = 160000
export function parseCSV(text: string): TableData {
  const parsed = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { skipEmptyLines: 'greedy' })
  const errors = parsed.errors.filter(error => error.code !== 'UndetectableDelimiter')
  if (errors.length) throw new Error(`CSV parsing failed: ${errors[0].message}`)
  if (parsed.data.length < 2) throw new Error('The CSV needs a header row and at least one data row.')
  const [headers, ...rows] = parsed.data
  if (headers.some(h => !h.trim()) || new Set(headers).size !== headers.length) throw new Error('CSV column headers must be non-empty and unique.')
  if (headers.length > 100 || rows.length > 50000) throw new Error('CSV limit: 100 columns and 50,000 rows. Split this file before importing.')
  if (rows.some(r => r.length !== headers.length)) throw new Error('CSV rows have different column counts. Correct the delimiter or missing cells before importing.')
  const stats: ColumnStats[] = headers.map((column, index) => {
    const cells = rows.map(row => row[index].trim())
    const nonEmpty = cells.filter(v => v !== '')
    const numeric = nonEmpty.filter(v => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(v)).map(Number).filter(Number.isFinite)
    const sum = numeric.length ? numeric.reduce((a, b) => a + b, 0) : null
    if (sum !== null && !Number.isFinite(sum)) throw new Error(`Numeric overflow in ${column}. Scale the values before importing.`)
    return { column, count: rows.length, missing: cells.length - nonEmpty.length, numericCount: numeric.length, nonNumericCount: nonEmpty.length - numeric.length, sum, mean: sum === null ? null : sum / numeric.length, min: numeric.length ? Math.min(...numeric) : null, max: numeric.length ? Math.max(...numeric) : null }
  })
  return { headers, rows, rowCount: rows.length, stats }
}
export function imageMime(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
  return null
}
export async function parseFile(path: string, projectId: string): Promise<{ asset: Asset; bytes: Buffer }> {
  if (statSync(path).size > MAX_FILE_BYTES) throw new Error('File exceeds the 20 MB import limit.')
  return parseBytes(basename(path), readFileSync(path), projectId)
}
export async function parseBytes(name: string, bytes: Buffer, projectId: string): Promise<{ asset: Asset; bytes: Buffer }> {
  if (bytes.length > MAX_FILE_BYTES) throw new Error('File exceeds the 20 MB import limit.')
  const ext = extname(name).toLowerCase()
  const asset: Asset = { id: id(), projectId, name, mime: 'text/plain', kind: 'text', size: bytes.length, createdAt: now() }
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    const mime = imageMime(bytes)
    if (!mime) throw new Error('This is not a valid PNG, JPEG, or WebP image.')
    asset.kind = 'image'; asset.mime = mime
  } else if (ext === '.pdf') {
    const { PDFParse } = await import('pdf-parse')
    const parser = new PDFParse({ data: new Uint8Array(bytes) })
    try {
      const result = await parser.getText()
      asset.text = result.text; asset.pages = result.total; asset.kind = 'pdf'; asset.mime = 'application/pdf'
      if (!result.pages.some(page => page.text.trim())) throw new Error('This PDF has no extractable text. OCR is not connected; export the pages as PNG/JPEG and analyze with a vision-capable model.')
      const emptyPages = result.pages.filter(page => !page.text.trim()).map(page => page.num)
      if (emptyPages.length) asset.text = `Extraction note: pages ${emptyPages.join(', ')} have no extractable text (blank or scanned). Their visual contents were NOT read.\n\n${asset.text}`
    } finally { await parser.destroy() }
  } else if (['.txt', '.md', '.csv', '.json', '.js', '.ts', '.tsx', '.jsx', '.py', '.html', '.css', '.log', '.yaml', '.yml'].includes(ext)) {
    try { asset.text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch { throw new Error('Save this text file using UTF-8 encoding and import it again.') }
    if (asset.text.includes('\0')) throw new Error('Binary content cannot be read as a text file.')
    if (ext === '.csv') { asset.kind = 'csv'; asset.mime = 'text/csv'; asset.table = parseCSV(asset.text) }
  } else throw new Error(`Unsupported format ${ext || '(no extension)'}. Use UTF-8 text/code, CSV, text-based PDF, PNG, JPEG, or WebP.`)
  if (asset.text && asset.text.length > MAX_TEXT && asset.kind !== 'csv') throw new Error('Extracted text exceeds 160,000 characters. Split the document into smaller files; no content was silently omitted.')
  return { asset, bytes }
}
export async function importFile(store: Store, path: string, projectId: string) {
  store.require('projects', projectId)
  const { asset, bytes } = await parseFile(path, projectId)
  writeFileSync(store.assetPath(asset.id), bytes, { flush: true })
  store.put('assets', asset)
  return asset
}
export async function importBytes(store: Store, name: string, bytes: Buffer, projectId: string) {
  store.require('projects', projectId)
  const parsed = await parseBytes(name, bytes, projectId)
  writeFileSync(store.assetPath(parsed.asset.id), bytes, { flush: true })
  store.put('assets', parsed.asset)
  return parsed.asset
}
export function persistImage(store: Store, projectId: string, bytes: Buffer, name: string): Asset {
  const mime = imageMime(bytes)
  if (!mime) throw new Error('The image provider returned invalid image data. No text substitute was saved.')
  if (bytes.length > 50 * 1024 * 1024) throw new Error('Generated image exceeds the 50 MB storage limit.')
  const extension = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png'
  const actualName = name.replace(/\.[^.]+$/, '') + '.' + extension
  const asset: Asset = { id: id(), projectId, name: actualName, mime, kind: 'image', size: bytes.length, createdAt: now() }
  writeFileSync(store.assetPath(asset.id), bytes, { flush: true })
  store.put('assets', asset)
  return asset
}
export function fileContext(assets: Asset[]): string {
  return assets.filter(a => a.kind !== 'image').map(a => {
    if (a.table) return `FILE: ${a.name}\nAll-row statistics computed in code (numeric cells only; missing/non-numeric counts included):\n${JSON.stringify(a.table.stats)}\nCSV preview: first ${Math.min(a.table.rowCount, 200)} of ${a.table.rowCount} rows. Only statistics cover all rows; do not infer unseen rows.\n${Papa.unparse([a.table.headers, ...a.table.rows.slice(0, 200)])}`
    return `FILE: ${a.name}${a.pages ? ` (${a.pages} pages)` : ''}\n${a.text}`
  }).join('\n\n')
}

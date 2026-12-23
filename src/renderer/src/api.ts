import type { CommandMap, SynapseAPI, Asset } from '../../shared/types'

async function request(command: string, args: unknown): Promise<any> {
  return phase1Request('/api/command', { command, args })
}
function chooseFiles(): Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'; input.multiple = true
    input.accept = '.txt,.md,.csv,.pdf,.png,.jpg,.jpeg,.webp,.json,.js,.ts,.tsx,.jsx,.py,.html,.css,.yaml,.yml,.log'
    input.hidden = true
    const done = (files: File[]) => { input.remove(); resolve(files) }
    input.onchange = () => done(Array.from(input.files || []))
    input.addEventListener('cancel', () => done([]), { once: true })
    document.body.append(input); input.click()
  })
}
const base64 = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onerror = () => reject(new Error(`Could not read ${file.name}.`))
  reader.onload = () => resolve(String(reader.result).split(',')[1])
  reader.readAsDataURL(file)
})
export async function uploadFiles(projectId: string, files: File[], maxBytes = 20 * 1024 * 1024) {
  const assets: Asset[] = []; const errors: string[] = []
  for (const file of files.slice(0, 30)) {
    if (file.size > maxBytes) { errors.push(`${file.name}: File exceeds the ${Math.round(maxBytes / 1024 / 1024)} MB import limit.`); continue }
    try {
      const result = await request('assets.import', { projectId, files: [{ name: file.name, base64: await base64(file) }] })
      assets.push(...result.assets); errors.push(...result.errors)
    } catch (error) { errors.push(`${file.name}: ${(error as Error).message}`) }
  }
  if (files.length > 30) errors.push('Only the first 30 files were processed.')
  return { assets, errors }
}
async function download(file: { filename: string; base64?: string; url?: string }) {
  if (file.url) {
    if (!/^\/api\/assets\/[a-f0-9-]{36}\?download=1$/.test(file.url)) throw Error('Invalid media download address.')
    const response=await fetch(file.url);if(!response.ok)throw Error('This image is unavailable. Refresh and retry.')
    const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=url;link.download=file.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);return file.filename
  }
  const bytes = Uint8Array.from(atob(file.base64!), c => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  const link = document.createElement('a'); link.href = url; link.download = file.filename
  document.body.append(link); link.click(); link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
  return file.filename
}
export const api: SynapseAPI = {
  async invoke<K extends keyof CommandMap>(command: K, args: CommandMap[K]['args']): Promise<CommandMap[K]['result']> {
    if (command === 'assets.import') return await uploadFiles((args as { projectId: string }).projectId, await chooseFiles()) as CommandMap[K]['result']
    if (command === 'output.export' || command === 'project.export' || command === 'asset.download') return await download(await request(command, args)) as CommandMap[K]['result']
    if (command === 'link.open') {
      const url = new URL((args as { url: string }).url)
      if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Only web links may be opened.')
      window.open(url.href, '_blank', 'noopener,noreferrer')
      return undefined as CommandMap[K]['result']
    }
    return request(command, args)
  }
}

export async function phase1Request<T>(path: string, payload?: unknown): Promise<T> {
 let response: Response
 try { response = await fetch(path, { method: payload === undefined ? 'GET' : 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', 'X-Synapse-Web': '1' }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) }) }
 catch { throw new Error('Could not reach Synapse. Check your internet connection and retry. Your saved creations remain available.') }
 if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400) || (response.status === 401 && !response.headers.get('content-type')?.includes('application/json'))) {
  throw new Error('Your Cloudflare Access session needs a new sign-in. Reload this page, sign in, then check the job status before submitting again.')
 }
 if (!response.headers.get('content-type')?.includes('application/json')) {
  throw new Error('Synapse returned an unexpected response (HTTP ' + response.status + '). Check Worker status, then refresh to check for any saved job.')
 }
 const result = await response.json().catch(() => { throw new Error('Synapse returned unreadable job data. Refresh to check status before submitting again.') })
 if (!response.ok || !result.ok) throw new Error(result.error || 'The request failed. Please retry.')
 return result.value
}

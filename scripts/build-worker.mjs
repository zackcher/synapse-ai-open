import { createRequire } from 'node:module'
import { mkdirSync,writeFileSync } from 'node:fs'
const require=createRequire(import.meta.url)
const {build}=createRequire(require.resolve('vite/package.json'))('esbuild')
const result=await build({entryPoints:['cloudflare/worker.ts'],outfile:'worker-dist/worker.mjs',bundle:true,platform:'browser',format:'esm',target:'es2022',metafile:true})
const unsupported=Object.keys(result.metafile.inputs).filter(p=>(p.startsWith('src/server/')&&!['thinker','voiceover','video-generation','video-status'].some(name=>p==='src/server/routes/'+name+'.ts'))||p.includes('ffmpeg')||p.includes('sql.js')||p.includes('legacy-gateway'))
if(unsupported.length)throw Error('Worker imports incompatible server code: '+unsupported.join(', '))
mkdirSync('worker-dist',{recursive:true})
writeFileSync('worker-dist/import-audit.json',JSON.stringify({passed:true,inputs:Object.keys(result.metafile.inputs)},null,2))
console.log('Worker bundle passed: no Node backend, local SQLite or FFmpeg imports.')

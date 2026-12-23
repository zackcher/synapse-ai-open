import { createRequire } from 'node:module'
const require=createRequire(import.meta.url)
const {build}=createRequire(require.resolve('vite/package.json'))('esbuild')
await build({entryPoints:['src/server/service.ts'],outfile:'server-dist/service.mjs',bundle:true,platform:'node',format:'esm',packages:'external',target:'node22'})
await build({entryPoints:['cloudflare/worker.ts'],outfile:'server-dist/worker-check.mjs',bundle:true,platform:'browser',format:'esm',target:'es2022'})
console.log('Rendering service and Cloudflare Worker bundled successfully.')

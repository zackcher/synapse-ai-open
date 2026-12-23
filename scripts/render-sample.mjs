// A local, reproducible render using only the bundled fixture and installed binaries.
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const parent = resolve('.web-data', 'samples')
await mkdir(parent, { recursive: true })
const root = await mkdtemp(join(parent, 'bottle-'))
const outfile = join(root, 'sample-entry.mjs')
try {
  await build({
    stdin: {
      contents: "export { Store } from './src/server/store'; export { createSample } from './src/server/ugc-sample'",
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', packages: 'external', target: 'node22', outfile,
  })
  const { Store, createSample } = await import(pathToFileURL(outfile).href)
  const store = await Store.open(root)
  try {
    const sample = await createSample(store)
    if (!sample.videoPath) throw new Error('The sample renderer did not return a video.')
    console.log('Finished local render at', sample.videoPath)
  } finally {
    store.close()
  }
} finally {
  await rm(outfile, { force: true })
}

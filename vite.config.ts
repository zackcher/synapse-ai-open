import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createWebApi } from './src/server/http'

const root = fileURLToPath(new URL('.', import.meta.url))
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, root, ''), ...process.env }
  const api: Plugin = {
    name: 'synapse-local-web-api',
    async configureServer(server) {
      const backend = await createWebApi(resolve(root, '.web-data', mode), env)
      server.middlewares.use(backend.middleware)
      server.httpServer?.once('close', backend.close)
    },
    async configurePreviewServer(server) {
      const backend = await createWebApi(resolve(root, '.web-data', mode), env)
      server.middlewares.use(backend.middleware)
      server.httpServer.once('close', backend.close)
    }
  }
  return {
    root: resolve(root, 'src/renderer'),
    envDir: root,
    plugins: [react(), api],
    server: { host: '127.0.0.1', port: 5173, strictPort: true, fs: { allow: [resolve(root, 'src/renderer'), resolve(root, 'src/shared')] } },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true },
    build: { outDir: resolve(root, 'dist'), emptyOutDir: true }
  }
})

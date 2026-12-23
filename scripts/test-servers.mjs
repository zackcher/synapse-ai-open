import { spawn } from 'node:child_process'
const env={...process.env,SYNAPSE_ENABLE_GENERATION:'true',SYNAPSE_TEXT_KEY:'',SYNAPSE_VIDEO_KEY:'',SYNAPSE_IMAGE_KEY:'local-test-only',SYNAPSE_IMAGE_BASE_URL:'http://127.0.0.1:5299/v1',SYNAPSE_IMAGE_MODEL:'gpt-image-fixture',SYNAPSE_IMAGE_MODELS:'gpt-image-fixture'}
const children=[spawn(process.execPath,['scripts/mock-image-provider.mjs'],{stdio:'inherit',windowsHide:true}),spawn(process.execPath,['node_modules/vite/bin/vite.js',...(env.SYNAPSE_TEST_PREVIEW==='true'?['preview']:[]),'--mode','browser-test-'+Date.now(),'--port','5174'],{env,stdio:'inherit',windowsHide:true})]
for(const child of children)child.on('exit',()=>{for(const other of children)other.kill()})
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{for(const child of children)child.kill();process.exit()})

import { expect, it } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store, id, now } from '../src/server/store'
import { SettingsStore } from '../src/server/settings'
import { ImageService } from '../src/server/image-service'
import { IMAGE_FORMATS } from '../src/shared/image'
import { createCommands } from '../src/server/commands'
import { probeMedia } from '../src/server/ugc-render'

it('runs durable asynchronous image jobs with aspect guidance, exact exports, retry safety and video handoff',async()=>{
 const root=mkdtempSync(join(tmpdir(),'synapse-image-')),store=await Store.open(root)
 try{
  const env={SYNAPSE_ENABLE_GENERATION:'true',SYNAPSE_IMAGE_KEY:'fixture-only',SYNAPSE_IMAGE_MODELS:'gpt-image-fixture'},settings=new SettingsStore(store,env)
  const p={id:id(),name:'Product',goal:'',instructions:'',referenceIds:[],createdAt:now(),updatedAt:now()};store.put('projects',p)
  const calls:{prompt:string;size:string}[]=[]
  const service=new ImageService(store,settings,env,async(_config,_key,prompt,options)=>{calls.push({prompt,size:options.size});return readFileSync('src/renderer/public/samples/sample-product.png')})
  for(const f of IMAGE_FORMATS){
   const input={requestId:id(),projectId:p.id,prompt:'A product with natural lighting',model:'gpt-image-fixture',format:f.id,referenceIds:[],productIds:[]}
   const start=service.start(input)
   expect(start.status).toBe('queued')
   expect(service.start(input).id).toBe(start.id)
   await expect.poll(()=>service.state().jobs.find(j=>j.id===start.id)?.status,{timeout:20000}).toBe('ready')
   const job=service.state().jobs.find(j=>j.id===start.id)!
   expect(calls.at(-1)?.prompt).toContain(f.ratio+' final canvas')
   expect(calls.at(-1)?.size).toBe(f.providerSize)
   const exported=await probeMedia(store.assetPath(job.exportAssetId!))
   expect(exported.video).toMatchObject({width:f.width,height:f.height})
   expect(job.generatedWidth).toBeGreaterThan(0)
  }
  expect(calls).toHaveLength(4)
  const commands=createCommands(store,settings,env)
  const j=service.state().jobs[0]
  const video=await commands.handle('image.useInVideo',{assetId:j.assetId}) as {id:string}
  const ugc=store.get('ugc',video.id)!
  expect(ugc.productImageId).toBeTruthy()
  expect(ugc.productImageId).not.toBe(j.assetId)
  expect(readFileSync(store.assetPath(ugc.productImageId!))).toEqual(readFileSync(store.assetPath(j.assetId!)))
  expect(store.require('projects',p.id).name).toBe('Product')
 }finally{store.close();rmSync(root,{recursive:true,force:true})}
},90000)

it('refuses unsupported models and foreign references; persists provider failures without fake results',async()=>{
 const root=mkdtempSync(join(tmpdir(),'synapse-image-failure-')),store=await Store.open(root)
 try{
  const env={SYNAPSE_ENABLE_GENERATION:'true',SYNAPSE_IMAGE_KEY:'fixture-secret'},settings=new SettingsStore(store,env)
  const p={id:id(),name:'Test',goal:'',instructions:'',referenceIds:[],createdAt:now(),updatedAt:now()};store.put('projects',p)
  const service=new ImageService(store,settings,env,async()=>{throw Error('Provider unavailable fixture-secret')})
  const input={requestId:id(),projectId:p.id,prompt:'Test',model:'gpt-image-1.5',format:'square',referenceIds:[],productIds:[]}
  expect(()=>service.start({...input,model:'unsupported'})).toThrow(/configured/)
  expect(()=>service.start({...input,referenceIds:[id()]})).toThrow(/record/)
  const job=service.start(input)
  await expect.poll(()=>service.state().jobs[0].status).toBe('failed')
  expect(service.state().jobs[0].error).not.toContain('fixture-secret')
  expect(service.state().jobs[0].assetId).toBeNull()
  store.put('imageJobs',{...store.require('imageJobs',job.id),status:'running'})
  const resumed=new ImageService(store,settings,env)
  expect(resumed.state().jobs[0].status).toBe('interrupted')
 }finally{store.close();rmSync(root,{recursive:true,force:true})}
})

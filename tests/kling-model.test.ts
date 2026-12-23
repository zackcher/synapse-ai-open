import {handleVideoGenerationRoute} from '../src/server/routes/video-generation'
import {afterEach,describe,expect,it,vi} from 'vitest'
import {resolveKlingMotionModel,KLING_V4_MODELS} from '../src/shared/kling-model'
import {KlingProvider} from '../src/domain/providers/kling/kling.provider'
import {parseServerEnv} from '../src/config/env.schema'
afterEach(()=>vi.restoreAllMocks())
const request={firstFrameUrl:'data:image/png;base64,aW1hZ2U=',motionPrompt:'Hold the product steadily.',durationSeconds:5,aspectRatio:'9:16' as const,requestId:'single-click'}
const provider=(transport:typeof fetch)=>new KlingProvider({apiKey:'fixture-key',baseUrl:'https://api-singapore.klingai.com',resolution:'720p'},transport)
describe('configured Kling model contract',()=>{
 it.each([
  ['kling 4.0','kling-4.0'],['kling-4.0','kling-4.0'],[' KLING 4.0 ','kling-4.0'],
  ['kling 4.0 flash','kling-4.0-flash'],['kling-4.0-flash','kling-4.0-flash'],[undefined,'kling-4.0'],
 ])('maps %s without substituting a model',(raw,model)=>expect(resolveKlingMotionModel(raw)).toEqual({model,error:null}))
 it.each(['','kling-v3','kling-v4','kling-v4-0','kling 5','constructor','toString'])('blocks unsupported configuration %s without breaking voice config',raw=>{
  const env=parseServerEnv({SYNAPSE_KLING_MODEL:raw,ELEVENLABS_DEFAULT_VOICE_ID:'voice'})
  expect(env.ELEVENLABS_DEFAULT_VOICE_ID).toBe('voice')
  expect(resolveKlingMotionModel(raw)).toMatchObject({model:null,error:expect.stringContaining('No model substitution')})
 })
 it.each(['kling-4.0','kling-4.0-flash'] as const)('sends the exact documented %s payload with no voice/legacy parameters',async model=>{
  const transport=vi.fn<typeof fetch>(async(url,init)=>{
   expect(String(url)).toBe('https://api-singapore.klingai.com'+KLING_V4_MODELS[model].endpoint)
   expect(init?.method).toBe('POST');expect(init?.redirect).toBe('manual')
   expect(JSON.parse(String(init?.body))).toEqual({
    contents:[{type:'prompt',text:'Silent footage, no speech, music or sound. Hold the product steadily.'},{type:'first_frame',url:'aW1hZ2U='}],
    settings:{resolution:'720p',duration:5},options:{external_task_id:'single-click'}
   })
   return Response.json({code:0,data:{id:'task-1',status:'submitted'}})
  })
  expect(await provider(transport).generate({...request,motionModel:model})).toMatchObject({taskId:'task-1',status:'queued'})
  expect(transport).toHaveBeenCalledTimes(1)
 })
 it.each(['kling-4.0','kling-4.0-flash'] as const)('polls and reconciles %s with GET only and attributes its billing',async model=>{
  const transport=vi.fn<typeof fetch>(async(url,init)=>{
   expect(init?.method).toBe('GET')
   expect(new URL(String(url)).pathname).toBe('/tasks')
   return Response.json({code:0,data:[{id:'task-1',external_id:'single-click',status:'succeeded',outputs:[{id:'v',type:'video',url:'https://p1-kling.klingai.com/v.mp4'}],usage:{output_duration:'5'},billing:[{charge_type:'unit',amount:'3'}]}]})
  })
  const p=provider(transport),status=await p.getStatus('task-1',model)
  expect(status).toMatchObject({status:'completed',taskId:'task-1',videoUrl:'https://p1-kling.klingai.com/v.mp4'})
  expect(status.providerBilling).toEqual(model==='kling-4.0'?{v4:{model,outputDuration:'5',charges:[{type:'unit',amount:'3'}]}}:{flash:{outputDuration:'5',charges:[{type:'unit',amount:'3'}]}})
  expect((await p.reconcileV4('single-click',model))?.taskId).toBe('task-1')
  expect(transport).toHaveBeenCalledTimes(2)
 })
 it('does not change model or retry on provider rejection or timeout',async()=>{
  for(const response of ['rejected','timeout']){
   const transport=vi.fn<typeof fetch>(async()=>{
    if(response==='timeout')throw new DOMException('Timed out','TimeoutError')
    return Response.json({code:1102,message:'Account balance not enough'},{status:429})
   })
   await expect(provider(transport).generate({...request,motionModel:'kling-4.0'})).rejects.toThrow(response==='rejected'?'This request used Kling 4.0.':'submission timed out')
   expect(transport).toHaveBeenCalledTimes(1)
  }
 })
 it('rejects unknown runtime model and unsupported model duration before calling provider',async()=>{
  const transport=vi.fn<typeof fetch>(),p=provider(transport)
  expect(()=>p.generate({...request,motionModel:'other' as any})).toThrow('Unsupported Kling motion model')
  expect(()=>p.getStatus('id','other' as any)).toThrow('Unsupported saved Kling model')
  await expect(p.generate({...request,motionModel:'kling-4.0-flash',durationSeconds:21})).rejects.toThrow('3 to 20')
  await expect(p.generate({...request,motionModel:'kling-4.0',durationSeconds:31})).rejects.toThrow('3 to 30')
  expect(transport).not.toHaveBeenCalled()
 })
})

it('requires cached clients to review the current B-roll model before authorizing a paid request',()=>{
 const outbound=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('Unexpected call'))
 const input={projectId:crypto.randomUUID(),imageGenerationId:crypto.randomUUID(),route:'broll'}
 expect(()=>handleVideoGenerationRoute(input,{} as any)).toThrow('UGC Video requires a speech method')
 expect(outbound).not.toHaveBeenCalled()
})

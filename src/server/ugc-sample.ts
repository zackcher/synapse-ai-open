import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { blankUgc, type UgcProject, type UgcScene } from '../shared/ugc'
import { Store, id, now } from './store'
import { persistImage } from './files'
import { probeMedia, renderUgc, runMedia, hashContent } from './ugc-render'
import { creativeWorkflow } from './creative-agents'

const pending = new WeakMap<Store, Promise<UgcProject>>()
export function createSample(store: Store): Promise<UgcProject> {
  const active = pending.get(store)
  if (active) return active
  const ready = store.all('ugc').find(p => p.sample && p.videoPath && existsSync(p.videoPath))
  if (ready) return Promise.resolve(ready)
  const promise = build(store).finally(()=>pending.delete(store))
  pending.set(store,promise); return promise
}
async function build(store: Store) {
  const projectId = id(), jobId = id()
  const folder = join(store.root, 'ugc-media', jobId)
  mkdirSync(folder, {recursive:true})
  store.put('projects',{id:projectId,name:'Everyday bottle · Sample',goal:'Local sample media. No paid generation.',instructions:'Fictional demonstration product and offer.',referenceIds:[],createdAt:now(),updatedAt:now()})
  const job = {id:jobId,projectId,status:'running' as const,stage:'Rendering local sample',error:null,sceneIndex:null,startedAt:now(),updatedAt:now(),finishedAt:null}
  store.put('ugcJobs',job)
  try {
    const fontPath=process.env.SYNAPSE_SAMPLE_FONT||['C:/Windows/Fonts/arial.ttf','/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf','/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf'].find(existsSync)
    if(!fontPath)throw new Error('Set SYNAPSE_SAMPLE_FONT to an installed TrueType font.')
    const fontFile=fontPath.replace(/:/g,'\\:')
    const lines = ['Meet the everyday bottle.','Made for your daily routine.','Save ten percent. Shop now.']
    const scenes: UgcScene[] = []
    for(let i=0;i<3;i++){
      const audio = join(process.cwd(),'samples','audio','scene-'+i+'.wav')
      if(!existsSync(audio)) throw new Error('Local sample audio is missing. See samples/README.md.')
      const duration = (await probeMedia(audio)).duration
      const clip = join(folder,'scene-'+i+'.mp4')
      const color = ['0xDADFD3','0xCBD2C6','0xE0D5C6'][i]
      const x = [245,225,245][i], y = [340,315,340][i]
      const art = 'drawbox=x=0:y=1040:w=720:h=240:color=0xB8BEAD:t=fill,drawbox=x='+x+':y='+y+':w=230:h=580:color=0x526352:t=fill,drawbox=x='+(x+20)+':y='+(y-60)+':w=190:h=70:color=0x29372D:t=fill,drawbox=x='+(x+18)+':y='+(y+240)+':w=194:h=170:color=0xEFF0E7:t=fill,drawtext=fontfile='+fontFile+':text=EVERYDAY:fontcolor=0x29372D:fontsize=27:x='+(x+38)+':y='+(y+290)+',drawtext=fontfile='+fontFile+':text=SAMPLE:fontcolor=0x29372D:fontsize=22:x=40:y=48'
      await runMedia(ffmpeg!,['-y','-hide_banner','-f','lavfi','-i','color=c='+color+':s=720x1280:r=24:d=5.2','-i',audio,'-vf',art,'-af','adelay=700:all=1,apad=whole_dur=5.2','-t','5.2','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',clip],folder)
      scenes.push({index:i,start:i*5,duration:5,title:['The introduction','The everyday moment','The invitation'][i],narration:lines[i],visualPrompt:['Centered product silhouette on a soft sage background.','Move closer to the product; keep the label readable.','Return to the hero composition and hold the offer.'][i],overlay:['Everyday bottle','Made for your daily routine','10% off · Shop now'][i],referenceAssetId:null,clipPath:clip,transcript:lines[i],captions:[{text:lines[i],start:0.7,end:Math.min(4.8,0.7+duration)}],status:'ready',error:null,providerTaskId:null,fingerprint:hashContent({sample:i,lines})})
    }
    const photo = join(folder,'sample-product.png')
    await runMedia(ffmpeg!,['-y','-i',scenes[0].clipPath!,'-frames:v','1',photo],folder)
    const asset = persistImage(store,projectId,readFileSync(photo),'Sample illustrated bottle.png')
    let project: UgcProject = {...blankUgc(projectId),sample:true,productImageId:asset.id,productName:'Everyday bottle',facts:['Made for your daily routine','Illustrated sample product','Fictional demonstration offer'],price:'$28',offer:'10% off',cta:'Shop now',factsConfirmed:true,style:'Everyday routine',scenes,step:'Review'}
    store.put('ugc',project)
    const videoPath = await renderUgc(store.root,jobId,scenes,creativeWorkflow(project).brief)
    project = {...project,videoPath,videoFingerprint:hashContent(scenes),updatedAt:now()}
    project.creative=creativeWorkflow(project,true)
    store.put('ugc',project)
    store.put('ugcJobs',{...job,status:'ready',stage:'Sample MP4 verified',updatedAt:now(),finishedAt:now()})
    return project
  } catch(error){
    store.put('ugcJobs',{...job,status:'failed',stage:'Sample assembly failed',error:(error as Error).message,updatedAt:now(),finishedAt:now()})
    throw error
  }
}

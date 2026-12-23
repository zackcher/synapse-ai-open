import { readFileSync } from 'node:fs'
import ffmpeg from 'ffmpeg-static'
import { z } from 'zod'
import { Store, id, now } from './store'
import { SettingsStore } from './settings'
import { imageRequest, safeError } from './providers'
import { persistImage } from './files'
import { probeMedia, runMedia } from './ugc-render'
import { IMAGE_FORMATS, type ImageJob, type ImageStudioState } from '../shared/image'

const schema = z.object({ requestId: z.string().uuid(), projectId: z.string().uuid(), prompt: z.string().trim().min(1).max(20000), model: z.string().min(1).max(150), format: z.enum(['portrait','square','story','landscape']), referenceIds: z.array(z.string().uuid()).max(5), productIds: z.array(z.string().uuid()).max(5) })
export function compositionPrompt(job: Pick<ImageJob,'prompt'|'format'|'referenceIds'|'productIds'>) {
  const format = IMAGE_FORMATS.find(f=>f.id===job.format)!
  return job.prompt + '\nCompose for a ' + format.ratio + ' final canvas ('+format.width+' × '+format.height+'). Keep the entire subject and important text inside the frame. Native generation uses '+format.providerSize+'; the final export will fit the entire image proportionally with neutral padding, without stretching or cropping.\nThe first '+job.referenceIds.length+' attached images are visual references. The remaining '+job.productIds.length+' are product images: preserve their product identity, packaging, logos and colors.'
}
export class ImageService {
  private active = new Set<string>()
  constructor(private store: Store, private settings: SettingsStore, private env: Record<string,string|undefined>, private generate = imageRequest) {
    for(const job of store.all('imageJobs').filter(j=>['queued','running'].includes(j.status))) store.put('imageJobs',{...job,status:'interrupted',stage:'Server restarted',error:'The server restarted. Check provider history before retrying; a charge may already exist.',updatedAt:now()})
  }
  state(): ImageStudioState {
    const config=this.settings.config(), status=this.settings.public()
    const ids=(this.env.SYNAPSE_IMAGE_MODELS||config.image.model).split(',').map(s=>s.trim()).filter(s=>/^gpt-image-[a-zA-Z0-9.\-]+$/.test(s))
    return {jobs:this.store.all('imageJobs'),models:[...new Set(ids)].map(id=>({id,label:id})),enabled:status.generationEnabled,configured:config.image.reuseTextKey?status.keys.text:status.keys.image}
  }
  start(raw: unknown) {
    const input=schema.parse(raw)
    const existing=this.store.all('imageJobs').find(j=>j.requestId===input.requestId)
    if(existing)return existing
    this.store.require('projects',input.projectId)
    if(!this.state().models.some(m=>m.id===input.model))throw new Error('Select an image model configured by the server administrator.')
    this.settings.key('image')
    const ids=[...input.referenceIds,...input.productIds]
    if(ids.length>5)throw new Error('Use at most five product and reference images combined.')
    this.store.assertAssets(input.projectId,ids)
    if(ids.some(id=>this.store.require('assets',id).kind!=='image'))throw new Error('References must be PNG, JPEG or WebP images.')
    if(this.active.size>=2)throw new Error('Two images are already generating. Wait for one to finish.')
    const job:ImageJob={...input,id:id(),status:'queued',stage:'Queued for image generation',error:null,assetId:null,exportAssetId:null,createdAt:now(),updatedAt:now()}
    this.store.put('imageJobs',job);this.active.add(job.id)
    setTimeout(()=>void this.run(job).finally(()=>this.active.delete(job.id)),0)
    return job
  }
  private save(job:ImageJob,patch:Partial<ImageJob>){return this.store.put('imageJobs',{...job,...patch,updatedAt:now()})}
  private async run(job:ImageJob) {
    try {
      job=this.save(job,{status:'running',stage:'Generating with '+job.model})
      const refs=[...job.referenceIds,...job.productIds].map(id=>this.store.require('assets',id))
      const format=IMAGE_FORMATS.find(f=>f.id===job.format)!
      const bytes=await this.generate({...this.settings.config().image,model:job.model},this.settings.key('image'),compositionPrompt(job),{size:format.providerSize,quality:'auto',format:'png'},refs.map(a=>({bytes:readFileSync(this.store.assetPath(a.id)),mime:a.mime,name:a.name})))
      const asset=persistImage(this.store,job.projectId,bytes,'generated-'+job.id+'.png')
      const generated=await probeMedia(this.store.assetPath(asset.id))
      if(!generated.video?.width||!generated.video?.height)throw new Error('The provider image could not be decoded. No successful result was reported.')
      job=this.save(job,{assetId:asset.id,generatedWidth:generated.video.width,generatedHeight:generated.video.height,stage:'Preparing '+format.width+' × '+format.height+' export'})
      if(!ffmpeg)throw new Error('Image export requires FFmpeg on the rendering service.')
      const output=this.store.assetPath(id())+'.png'
      await runMedia(ffmpeg,['-y','-i',this.store.assetPath(asset.id),'-vf','scale='+format.width+':'+format.height+':force_original_aspect_ratio=decrease:flags=lanczos,pad='+format.width+':'+format.height+':(ow-iw)/2:(oh-ih)/2:color=0xF7F4EE,setsar=1','-frames:v','1',output])
      const check=await probeMedia(output)
      if(check.video?.width!==format.width||check.video?.height!==format.height)throw new Error('Export dimensions did not pass verification.')
      const exported=persistImage(this.store,job.projectId,readFileSync(output),'synapse-'+format.ratio.replace(':','x')+'-'+job.id+'.png')
      // The temporary PNG is ours and is no longer needed after the verified asset is persisted.
      const {unlinkSync}=await import('node:fs');unlinkSync(output)
      this.save(job,{status:'ready',stage:'Image and export ready',exportAssetId:exported.id})
    } catch(error) {this.save(job,{status:'failed',stage:'Image generation stopped',error:safeError(error,[this.env.SYNAPSE_TEXT_KEY||'',this.env.SYNAPSE_IMAGE_KEY||''])})}
  }
}

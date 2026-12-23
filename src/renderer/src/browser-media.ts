import { IMAGE_FORMATS,type ImageJob } from '../../shared/image'
import { api } from './api'
async function picture(id:string,projectId:string){
 const image=new Image();image.src=await api.invoke('asset.preview',{id,projectId});await image.decode();return image
}
function fittedCanvas(image:HTMLImageElement,width:number,height:number){
 const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height
 const context=canvas.getContext('2d');if(!context)throw Error('This browser cannot prepare an image export.')
 context.fillStyle='#F7F7F4';context.fillRect(0,0,width,height)
 const scale=Math.min(width/image.naturalWidth,height/image.naturalHeight),w=image.naturalWidth*scale,h=image.naturalHeight*scale
 context.drawImage(image,(width-w)/2,(height-h)/2,w,h);return canvas
}
export async function exportImage(job:ImageJob){
 if(!job.assetId)throw Error('Wait for the generated image before exporting.')
 const f=IMAGE_FORMATS.find(f=>f.id===job.format)!;const canvas=fittedCanvas(await picture(job.assetId,job.projectId),f.width,f.height)
 const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(Error('Could not export this image. Retry in a current browser.')),'image/png'))
 const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='synapse-'+f.width+'x'+f.height+'.png';link.click();setTimeout(()=>URL.revokeObjectURL(url),60000)
}
export async function videoReference(assetId:string,projectId:string){
 const canvas=fittedCanvas(await picture(assetId,projectId),720,1280)
 return canvas.toDataURL('image/jpeg',0.9).split(',')[1]
}

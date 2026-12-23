import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createWebApi } from './http'
import type { Store } from './store'

const token=process.env.SYNAPSE_SERVICE_TOKEN||''
const gateway=(process.env.SYNAPSE_GATEWAY_URL||'').replace(/\/+$/,'')
if(token.length<32||!gateway.startsWith('https://'))throw new Error('Configure a long SYNAPSE_SERVICE_TOKEN and HTTPS SYNAPSE_GATEWAY_URL.')
const root=process.env.SYNAPSE_DATA_DIR||'/data'
const sessions=new Map<string,Promise<Awaited<ReturnType<typeof createWebApi>>>>()
const mirrored=new Set<string>()
const mirrors=new Map<string,Promise<void>>()
const allowed=new Set(['snapshot','project.create','project.update','session.update','assets.import','asset.preview','asset.download','image.state','image.start','image.useInVideo','ugc.get','ugc.update','ugc.confirm','ugc.configure','ugc.manualScript','ugc.script','ugc.scene.update','ugc.start','ugc.sample'])
let config:Record<string,string|undefined>={},refreshed=0
async function configuration(){
 if(Date.now()-refreshed<30000)return config
 const r=await fetch(gateway+'/internal/config',{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(15000)})
 if(!r.ok)throw new Error('Worker configuration unavailable. Check service token and internal route access.')
 Object.assign(config,await r.json());refreshed=Date.now();return config
}
function authorized(value:string){const a=Buffer.from(value),b=Buffer.from('Bearer '+token);return a.length===b.length&&timingSafeEqual(a,b)}
async function mirror(store:Store,owner:string){
 const previous=mirrors.get(owner)||Promise.resolve()
 const work=previous.catch(()=>{}).then(async()=>{
   const media=store.all('assets').filter(a=>a.kind==='image').map(a=>({key:'assets/'+a.id,path:store.assetPath(a.id),mime:a.mime,version:a.id}))
   for(const p of store.all('ugc'))if(p.videoPath&&store.all('ugcJobs').filter(j=>j.projectId===p.id).at(-1)?.status==='ready')media.push({key:'ugc/'+p.id+'/video',path:p.videoPath,mime:'video/mp4',version:p.videoFingerprint||p.updatedAt})
   for(const item of media){
     const cache=owner+'/'+item.key+'/'+item.version
     if(mirrored.has(cache))continue
     const bytes=readFileSync(item.path)
     const r=await fetch(gateway+'/internal/media/'+owner+'/'+item.key,{method:'PUT',headers:{Authorization:'Bearer '+token,'Content-Type':item.mime,'Content-Length':String(bytes.length),'X-Synapse-Media-Version':item.version},body:bytes,redirect:'error',signal:AbortSignal.timeout(120000)})
     if(!r.ok)throw new Error('Persistent R2 media storage is unavailable. Retry after checking the Worker MEDIA binding.')
     mirrored.add(cache)
   }
 })
 mirrors.set(owner,work);try{await work}finally{if(mirrors.get(owner)===work)mirrors.delete(owner)}
}
const server=createServer(async(req,res)=>{
 const send=(status:number,error:string)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({ok:false,error}))}
 if(req.url==='/health'){res.writeHead(200,{'Content-Type':'text/plain'});res.end('synapse-renderer');return}
 if(!authorized(req.headers.authorization||'')){send(401,'Unauthorized rendering service request.');return}
 const owner=String(req.headers['x-synapse-owner']||'')
 if(!/^[a-f0-9]{64}$/.test(owner)){send(403,'Missing verified workspace identity.');return}
 try{
   const env=await configuration()
   if(!sessions.has(owner)){
     if(sessions.size>=100){send(503,'Rendering service workspace capacity reached. Contact the administrator.');return}
     const promise=createWebApi(join(root,owner),env,{trustedService:true,allowedCommands:allowed,afterCommand:async(store,command)=>{if(['snapshot','image.state','ugc.get','assets.import','image.useInVideo'].includes(command))await mirror(store,owner)}})
     sessions.set(owner,promise);promise.catch(()=>sessions.delete(owner))
   }
   const backend=await sessions.get(owner)!
   await backend.middleware(req,res,()=>send(404,'Unknown service route.'))
 }catch{send(503,'The rendering service or persistent media storage is unavailable. Check its configuration and retry.')}
})
server.listen(Number(process.env.PORT||8788),'0.0.0.0',()=>console.log('Synapse rendering service listening. Provider secrets are held by the Cloudflare Worker.'))
process.on('SIGTERM',()=>{server.close();setTimeout(()=>process.exit(0),30000).unref()})

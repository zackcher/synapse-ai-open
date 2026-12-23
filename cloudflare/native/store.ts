import type { Env, CloudJob, JobKind } from './types'
import { now,uuid } from './types'
export class CloudStore {
 constructor(readonly env:Env,readonly owner:string){}
 async all<T=any>(collection:string):Promise<T[]>{
  const r=await this.env.DB.prepare('SELECT value FROM synapse_records WHERE owner=? AND collection=? ORDER BY updated_at LIMIT 300').bind(this.owner,collection).all<{value:string}>()
  return r.results.map(v=>JSON.parse(v.value))
 }
 async get<T=any>(collection:string,id:string):Promise<T|null>{
  const r=await this.env.DB.prepare('SELECT value FROM synapse_records WHERE owner=? AND collection=? AND id=?').bind(this.owner,collection,id).first<{value:string}>()
  return r?JSON.parse(r.value):null
 }
 async require<T=any>(collection:string,id:string):Promise<T>{const value=await this.get<T>(collection,id);if(!value)throw Error('This record is unavailable in your account. Refresh the studio.');return value}
 async put<T extends {id:string}>(collection:string,value:T):Promise<T>{
  await this.env.DB.prepare('INSERT INTO synapse_records(owner,collection,id,value,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(owner,collection,id) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(this.owner,collection,value.id,JSON.stringify(value),now()).run();return value
 }
 async assertAssets(projectId:string,ids:string[]){for(const id of ids){const a=await this.require('assets',id);if(a.projectId!==projectId||a.kind!=='image')throw Error('Use images from the selected collection.')} }
 key(id:string){return this.owner+'/assets/'+id}
 async jobs(kind?:JobKind):Promise<CloudJob[]>{
  const r=await this.env.DB.prepare('SELECT value FROM synapse_jobs WHERE owner=? AND (? IS NULL OR kind=?) ORDER BY created_at DESC LIMIT 300').bind(this.owner,kind||null,kind||null).all<{value:string}>()
  return r.results.map(v=>JSON.parse(v.value)).reverse()
 }
 async job(id:string){const r=await this.env.DB.prepare('SELECT value FROM synapse_jobs WHERE owner=? AND id=?').bind(this.owner,id).first<{value:string}>();return r?JSON.parse(r.value) as CloudJob:null}
 async createJob(kind:JobKind,projectId:string,requestId:string,params:any):Promise<{job:CloudJob;created:boolean}>{
  const t=now(),job:CloudJob={id:uuid(),owner:this.owner,requestId,kind,projectId,state:'submitting',providerId:null,params,result:null,error:null,nextPoll:Date.now()+30000,leaseUntil:Date.now()+60000,createdAt:t,updatedAt:t}
  const r=await this.env.DB.prepare('INSERT INTO synapse_jobs(owner,id,request_id,kind,state,project_id,value,next_poll,lease_until,created_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,request_id) DO NOTHING').bind(this.owner,job.id,requestId,kind,job.state,projectId,JSON.stringify(job),job.nextPoll,job.leaseUntil,t).run()
  if(r.meta.changes)return {job,created:true}
  const existing=await this.env.DB.prepare('SELECT value FROM synapse_jobs WHERE owner=? AND request_id=?').bind(this.owner,requestId).first<{value:string}>()
  if(!existing)throw Error('Could not persist the generation request. Retry shortly.')
  const prior=JSON.parse(existing.value);if(prior.projectId!==projectId||prior.kind!==kind)throw Error('This request ID already belongs to another operation. Start a new request.')
  return {job:JSON.parse(existing.value),created:false}
 }
 async saveJob(job:CloudJob,patch:Partial<CloudJob>):Promise<CloudJob>{
  const next={...job,...patch,updatedAt:now()}
  await this.env.DB.prepare('UPDATE synapse_jobs SET state=?,value=?,next_poll=?,lease_until=? WHERE owner=? AND id=?').bind(next.state,JSON.stringify(next),next.nextPoll,next.leaseUntil,this.owner,job.id).run();return next
 }
 async claim(job:CloudJob){
  const t=Date.now()
  const r=await this.env.DB.prepare("UPDATE synapse_jobs SET lease_until=? WHERE owner=? AND id=? AND lease_until<? AND next_poll<=? AND state IN ('queued','running','submitting')").bind(t+60000,this.owner,job.id,t,t).run()
  return !!r.meta.changes
 }
}

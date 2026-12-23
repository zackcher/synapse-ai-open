import { ZodError } from 'zod'
import { ProjectInputSchema } from '../../domain/project/project.schema'
import type { ProjectInput } from '../../domain/project/project.types'
import { createThinkerService,ThinkerInvalidOutputError } from '../../domain/thinker/thinker.service'
import type { ThinkerServiceDependencies } from '../../domain/thinker/thinker.service'

export type ThinkerRouteDependencies=ThinkerServiceDependencies & {
 secret?:string
 prepareInput?:(input:ProjectInput)=>Promise<ProjectInput>
}
const response=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
const safe=(message:string,secret?:string)=>message.replaceAll(secret||'__absent_secret__','[redacted]').replace(/sk-[A-Za-z0-9_-]+/g,'[redacted]').slice(0,1000)

/** Framework-free adapter, used by the authenticated Worker and local development middleware. */
export async function handleThinkerRoute(body:unknown,deps:ThinkerRouteDependencies):Promise<Response>{
 let input:ProjectInput
 try{input=ProjectInputSchema.parse(body)}
 catch(error){return response({success:false,code:'INVALID_PROJECT_INPUT',error:error instanceof ZodError?error.issues.map(i=>i.path.join('.')+': '+i.message).join('; ').slice(0,1000):'Check the project input.'},400)}
 try{
  if(deps.prepareInput)input=await deps.prepareInput(input)
  const data=await createThinkerService(deps).generate(input)
  return response({success:true,data})
 }catch(error){
  if(error instanceof ThinkerInvalidOutputError)return response({success:false,code:'THINKER_INVALID_OUTPUT',error:safe(error.message,deps.secret)},502)
  const code=typeof (error as any)?.code==='string'?(error as any).code:'OPENAI_API_ERROR'
  const status=code==='configuration_required'||code==='invalid_secret_format'||code==='generation_disabled'?503:code==='insufficient_quota'||code==='rate_limit_exceeded'?429:502
  return response({success:false,code,error:safe(error instanceof Error?error.message:'The Thinker request failed. Try again later.',deps.secret)},status)
 }
}

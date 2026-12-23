import {afterEach,expect,it,vi} from 'vitest'
import {openaiRequest,diagnoseOpenAI} from '../cloudflare/native/phase1'
import type {Env} from '../cloudflare/native/types'
const env={OPENAI_API_KEY:'sk-private-fixture',SYNAPSE_PHASE1_ENABLED:'true'} as Env
afterEach(()=>vi.restoreAllMocks())
it('uses Workers-supported manual redirects and trims outer credential whitespace',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({id:'response-fixture'}))
 await openaiRequest({...env,OPENAI_API_KEY:' \n'+env.OPENAI_API_KEY+'\r\n'},'responses',{background:true})
 expect(fetcher.mock.calls[0][1]?.redirect).toBe('manual')
 expect((fetcher.mock.calls[0][1]?.headers as any).Authorization).toBe('Bearer '+env.OPENAI_API_KEY)
})
it('does not follow a redirect or send a credential to its destination',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(null,{status:307,headers:{Location:'https://untrusted.example/collect'}}))
 await expect(openaiRequest(env,'responses',{})).rejects.toMatchObject({code:'provider_redirect',definite:false})
 expect(fetcher).toHaveBeenCalledTimes(1)
 expect(String(fetcher.mock.calls[0][0])).toBe('https://api.openai.com/v1/responses')
})
it('rejects embedded control characters before submitting anything',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch')
 await expect(openaiRequest({...env,OPENAI_API_KEY:'sk-invalid\nembedded'},'responses',{})).rejects.toMatchObject({code:'invalid_secret_format',definite:true})
 expect(fetcher).not.toHaveBeenCalled()
})
it('retains a useful safe transport cause without retrying a submission',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValue(new TypeError('Network connection lost '+env.OPENAI_API_KEY))
 await expect(openaiRequest(env,'responses',{})).rejects.toMatchObject({code:'network_error',definite:false,message:expect.stringContaining('TypeError: Network connection lost [redacted]')})
 expect(fetcher).toHaveBeenCalledTimes(1)
})
it('checks model access only with GET and returns no secret',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({id:'gpt-6.1-sol'}))
 const result=await diagnoseOpenAI(env)
 expect(result).toMatchObject({diagnosticVersion:2,ok:true,modelAccessible:true,rawHeaderRejected:false})
 expect(JSON.stringify(result)).not.toContain(env.OPENAI_API_KEY)
 expect(fetcher.mock.calls.every(([,options])=>(!options?.method||options.method==='GET')&&options?.redirect==='manual')).toBe(true)
 expect(fetcher.mock.calls.every(([url])=>String(url).includes('/models/'))).toBe(true)
})
it('records a sanitized raw-header error and checks the normalized credential',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValueOnce(new TypeError('Invalid header '+env.OPENAI_API_KEY)).mockImplementation(async url=>Response.json({id:String(url).split('/').at(-1)}))
 const result=await diagnoseOpenAI({...env,OPENAI_API_KEY:env.OPENAI_API_KEY+'\n'})
 expect(result).toMatchObject({ok:true,rawHeaderRejected:true,normalizedOuterWhitespace:true})
 expect(result.rawError).not.toContain(env.OPENAI_API_KEY)
 expect(result).toMatchObject({models:[{name:'gpt-image-2.5-sunburst',accessible:true},{name:'gpt-4o-mini-tts',accessible:true}]})
 expect(fetcher).toHaveBeenCalledTimes(4)
})

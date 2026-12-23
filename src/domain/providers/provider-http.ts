// Provider errors are customer-visible: expose useful codes, never credentials.
export function safeProviderText(value:unknown,secrets:string[]=[]):string {
 let text=typeof value==='string'?value:''
 for(const secret of secrets)if(secret)text=text.split(secret).join('[redacted]')
 return text.replace(/Bearer\s+[A-Za-z0-9._~-]+/gi,'Bearer [redacted]').replace(/\b(?:sk|xi|key)-[A-Za-z0-9_-]{8,}/g,'[redacted]').replace(/[\u0000-\u001f]/g,' ').slice(0,400)
}
export async function providerHttpError(response:Response,provider:string,secrets:string[]):Promise<Error> {
 let body:any
 try{body=await response.json()}catch{}
 const detail=body?.detail||body?.error||body
 const rawCode=detail?.status||detail?.code||body?.code
 const code=safeProviderText(typeof rawCode==='number'?String(rawCode):rawCode,secrets).replace(/[^a-zA-Z0-9_.-]/g,'').slice(0,80)
 const message=safeProviderText(detail?.message||body?.message,secrets)
 return Error(provider+' returned HTTP '+response.status+(code?' ('+code+')':'')+(message?': '+message:'. Check provider access, model, voice and account balance.')+' No automatic retry was made.')
}
export function providerTransportError(error:unknown,provider:string,secrets:string[]):Error {
 const message=error instanceof Error?safeProviderText(error.message,secrets):''
 if(/illegal invocation|incorrect.*this|incompatible.*receiver/i.test(message))return Error(provider+' request could not start because of a server runtime error (fetch receiver). No automatic retry was made.')
 if(error instanceof Error&&['AbortError','TimeoutError'].includes(error.name))return Error(provider+' submission timed out. Check provider history before explicitly regenerating; no automatic retry was made.')
 return Error(provider+' submission connection failed'+(message?' ('+message+')':'')+'. Check provider history before explicitly regenerating; no automatic retry was made.')
}

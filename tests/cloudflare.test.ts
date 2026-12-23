import { afterEach, expect, it, vi } from 'vitest'
import { handle, equalSecret } from '../cloudflare/legacy-gateway'
afterEach(()=>vi.restoreAllMocks())
const env=()=>({SYNAPSE_SERVICE_TOKEN:'fixture-service-secret-long-value',MEDIA:{put:vi.fn(),get:vi.fn()},ASSETS:{fetch:vi.fn(async()=>new Response('app'))},ACCESS_TEAM_DOMAIN:'team.cloudflareaccess.com',ACCESS_AUD:'aud',RENDER_SERVICE_URL:'https://renderer.example.com',SYNAPSE_TEXT_KEY:'real-provider-secret',SYNAPSE_ENABLE_GENERATION:'true'}) as any
it('rejects unsigned API and internal requests without contacting the renderer',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch')
 const e=env()
 expect((await handle(new Request('https://studio.example.com/api/command',{method:'POST'}),e)).status).toBe(401)
 expect((await handle(new Request('https://studio.example.com/internal/config'),e)).status).toBe(401)
 expect(fetcher).not.toHaveBeenCalled()
 expect(equalSecret('','')).toBe(false)
})
it('keeps actual provider secrets on the Worker and constrains forwarded provider routes',async()=>{
 const e=env(),headers={Authorization:'Bearer '+e.SYNAPSE_SERVICE_TOKEN}
 const config=await (await handle(new Request('https://studio.example.com/internal/config',{headers}),e)).json() as any
 expect(JSON.stringify(config)).not.toContain('real-provider-secret')
 expect(config.SYNAPSE_TEXT_KEY).toBe(e.SYNAPSE_SERVICE_TOKEN)
 expect(config.SYNAPSE_IMAGE_BASE_URL).toBe('https://studio.example.com/internal/provider/image')
 const mock=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({data:[{b64_json:'fixture'}]}))
 const r=await handle(new Request('https://studio.example.com/internal/provider/image/images/generations',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{"model":"gpt-image-1.5"}'}),e)
 expect(r.status).toBe(200)
 expect(mock.mock.calls[0][0]).toBe('https://api.openai.com/v1/images/generations')
 expect((mock.mock.calls[0][1]?.headers as any).Authorization).toBe('Bearer real-provider-secret')
 expect((await handle(new Request('https://studio.example.com/internal/provider/image/billing',{headers}),e)).status).toBe(404)
})
it('requires the service token for private R2 writes and namespaces every object',async()=>{
 const e=env(),user='a'.repeat(64),asset='b'.repeat(8)+'-bbbb-bbbb-bbbb-'+ 'b'.repeat(12)
 const request=new Request('https://studio.example.com/internal/media/'+user+'/assets/'+asset,{method:'PUT',headers:{Authorization:'Bearer '+e.SYNAPSE_SERVICE_TOKEN,'Content-Type':'image/png','Content-Length':'3'},body:'png'})
 expect((await handle(request,e)).status).toBe(200)
 expect(e.MEDIA.put.mock.calls[0][0]).toBe(user+'/assets/'+asset)
 expect((await handle(new Request('https://studio.example.com/internal/media/'+user+'/assets/'+asset,{method:'PUT',body:'png'}),e)).status).toBe(401)
})

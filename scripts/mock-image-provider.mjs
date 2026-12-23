// Local test fixture only. This process has no upstream provider access.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
const image=readFileSync('src/renderer/public/samples/sample-product.png').toString('base64')
createServer(async(req,res)=>{
 if(req.url==='/health'){res.end('fixture');return}
 const chunks=[];for await(const c of req)chunks.push(c)
 const body=Buffer.concat(chunks).toString()
 if(!['/v1/images/generations','/v1/images/edits'].includes(req.url)){res.writeHead(404);res.end();return}
 await new Promise(resolve=>setTimeout(resolve,250))
 res.setHeader('Content-Type','application/json')
 if(body.includes('TEST_PROVIDER_FAILURE')){res.writeHead(429);res.end(JSON.stringify({error:{message:'Local fixture rate limit. Retry with a different prompt.'}}));return}
 res.end(JSON.stringify({data:[{b64_json:image}]}))
}).listen(5299,'127.0.0.1',()=>console.log('Local image provider fixture on 5299'))

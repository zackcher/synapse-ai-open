import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { probeMedia, renderUgc, captionsFile } from '../src/server/ugc-render'
import type { UgcScene } from '../src/shared/ugc'

describe('real MP4 editing workflow', () => {
  it('cuts and retimes three sources while preserving audible audio in every scene', async () => {
    expect(ffmpeg && existsSync(ffmpeg)).toBe(true)
    const root = mkdtempSync(join(tmpdir(), 'synapse-render-'))
    try {
      const scenes: UgcScene[] = []
      for (let index = 0; index < 3; index++) {
        const clip = join(root, 'input-'+index+'.mp4')
        const result = spawnSync(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c='+['red','green','blue'][index]+':s=360x640:r=24:d=5.5', '-f', 'lavfi', '-i', 'sine=frequency='+[440,660,880][index]+':sample_rate=48000:duration=5.5', '-t', '5.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip], {timeout:120000,windowsHide:true})
        expect(result.status, result.stderr?.toString()).toBe(0)
        scenes.push({index,start:index*5,duration:5,sourceIn:0.5,title:'Scene '+index,narration:'Shop now',visualPrompt:'Product',overlay:'Exact offer '+index,referenceAssetId:null,clipPath:clip,transcript:'Shop now',captions:[{text:'Shop now',start:1,end:2.5}],status:'ready',error:null,providerTaskId:'mock-id',fingerprint:'mock'})
      }
      expect(captionsFile(scenes)).toContain('Exact offer 2')
      const output=await renderUgc(root,'mock-render',scenes)
      const probed=await probeMedia(output)
      expect(probed.video).toMatchObject({width:720,height:1280,codec_name:'h264'})
      expect(probed.audio?.codec_name).toBe('aac')
      expect(probed.duration).toBeCloseTo(15,1)
      const plan=JSON.parse(readFileSync(join(root,'ugc-media','mock-render','edit-plan.json'),'utf8'))
      expect(plan.ranges.map((r:{start:number;end:number})=>[r.start,r.end])).toEqual([[0.5,5.5],[0.5,5.5],[0.5,5.5]])
      expect(plan.transcript.chunks.map((c:{timestamp:number[]})=>c.timestamp)).toEqual([[0.5,2],[5.5,7],[10.5,12]])
      const ass=readFileSync(join(root,'ugc-media','mock-render','captions.ass'),'utf8')
      expect(ass).toContain('0:00:10.50,0:00:12.00,Caption')
      const decoded=spawnSync(ffmpeg!,['-v','error','-i',output,'-vn','-ac','1','-ar','8000','-f','f32le','pipe:1'],{maxBuffer:2*1024*1024,timeout:30000,windowsHide:true})
      expect(decoded.status,decoded.stderr?.toString()).toBe(0)
      const audio=decoded.stdout
      for (let i=0;i<3;i++) {
        let energy=0,crossings=0,last=audio.readFloatLE((i*5+1)*8000*4)
        for(let j=0;j<8000;j++){const v=audio.readFloatLE(((i*5+1)*8000+j)*4);energy+=v*v;if(v>0&&last<=0)crossings++;last=v}
        expect(Math.sqrt(energy/8000)).toBeGreaterThan(0.04)
        expect(Math.abs(crossings-[440,660,880][i])).toBeLessThan(8)
      }
      await expect(renderUgc(root,'missing-timing',scenes.map(s=>({...s,captions:undefined})))).rejects.toThrow(/caption timing/)
    } finally { rmSync(root,{recursive:true,force:true}) }
  },180000)
})

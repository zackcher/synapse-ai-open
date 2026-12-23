import { test,expect,type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { Phase1Generation,Phase1Project,Phase1State,ThinkerOutput } from '../src/shared/phase1'
import type { ThinkerOutput as DomainThinkerOutput } from '../src/domain/thinker/thinker.types'
import { DEFAULT_MOTION_DIRECTION_PROMPT, DEFAULT_MOTION_NEGATIVE_PROMPT } from '../src/shared/phase2'
import { EMPTY_PHASE1_BRIEF } from '../src/shared/phase1'
const pid='11111111-1111-4111-8111-111111111111',aid='22222222-2222-4222-8222-222222222222'
const darijaScript = '  كتقلب على تخزين؟\nشوف هاد الديسك، زوين بزّاف.\n  '
const createdAt=new Date().toISOString()
const concept:ThinkerOutput={concept:{title:'A real serum moment',direction:'A relaxed creator introduces the serum in a believable morning moment.',visual_style:'Premium editorial UGC with natural skin texture.',composition:'The product stays prominent in a vertical composition.',lighting:'Soft window daylight.',camera:'Eye-level medium close-up.'},image_prompt:'Create a premium vertical advertising image of a woman naturally presenting the reference skincare serum. Preserve its label and proportions.',product_requirements:['Preserve the packaging and label.'],reference_instructions:['Use the original product identity.']}
const strictOutput:DomainThinkerOutput={version:'1.0',creative_direction:{concept:'A natural Moroccan UGC moment introduces the serum without staged luxury.',hook:'A simple moment in the morning routine.',visual_style:'Moroccan Natural UGC with realistic everyday skin texture.',presenter_direction:'A Moroccan woman in contemporary everyday clothing, with slightly parted lips showing a subtle hint of naturally shaded teeth and direct eye contact.',environment_direction:'A contemporary lived-in home with simple household objects.',camera_direction:'Eye-level medium close-up with natural Sony A7S III photographic character.',lighting_direction:'Soft natural household daylight and believable skin tones.'},visual_track:{image_prompt:concept.image_prompt+' The presenter has natural skin texture, contemporary clothing, relaxed posture and slightly parted lips with a subtle hint of naturally shaded teeth. Keep the room recognizable and the product firmly held.',kling_motion_prompt:'Subtle handheld creator feel, natural breathing and blinking. Preserve face, hands, product and stable background. No warping, deformation, mutation, sudden zooms or dramatic movement.'},audio_track:{video_script:'I keep this serum close during my morning routine. The bottle fits naturally in my hand, and sharing this simple moment feels like something I would show a friend at home today.',estimated_word_count:32,target_duration_seconds:15,language:'en'},generation_constraints:{aspect_ratio:'9:16',natural_slightly_parted_lips_start_frame:true,preserve_product_identity:true,avoid_luxury_staging:true}}
async function fixture(page:Page,options:{enabled?:boolean;thinkerError?:string;imageError?:string;phase2?:boolean;phase2Mock?:boolean;phase2ExistingVideo?:boolean;avatarEnabled?:boolean;legacyEnabled?:boolean;avatarFinishableVideo?:boolean;silentFinishableVideo?:boolean;videoError?:string;voiceError?:string}={}){
 const photo=await readFile('src/renderer/public/samples/sample-product.png')
 const assets:any[]=[]
 const state:Phase1State={projects:[],generations:[],configured:options.enabled!==false,enabled:options.enabled!==false,models:{thinker:'gpt-6.1-sol',image:'gpt-image-2.5-sunburst'},maxUploadBytes:5242880}
 let thinkers=0,images=0,polls:Record<string,number>={},sessionProject:string|null=null,lastImage:any=null
 await page.route('**/api/assets/**',r=>r.fulfill({contentType:'image/png',body:photo}))
 await page.route('**/api/command',async route=>{
  const {command,args}=route.request().postDataJSON();let value:any
  if(command==='snapshot')value={projects:state.projects.map(p=>({id:p.id,name:p.name,goal:p.brief.goal,instructions:'',referenceIds:p.brief.referenceIds,createdAt,updatedAt:createdAt})),assets,tasks:[],outputs:[],runs:[],session:{projectId:sessionProject},settings:{keys:{},generationEnabled:state.enabled},dataPath:'Cloudflare D1 + R2'}
  else if(command==='session.update'){sessionProject=args.projectId;value={projectId:sessionProject}}
  else if(command==='asset.preview')value='/api/assets/'+args.id
  else if(command==='asset.download')value={filename:'synapse-generated.png',url:'/api/assets/'+args.id+'?download=1'}
  else if(command==='assets.import'){const asset={id:aid,projectId:pid,name:args.files[0].name,mime:'image/png',kind:'image',size:photo.length,createdAt};assets.push(asset);value={assets:[asset],errors:[]}}
  else throw Error('Unexpected command '+command)
  await route.fulfill({json:{ok:true,value}})
 })
 await page.route('**/api/phase1',async route=>{
  for(const job of state.generations.filter(j=>j.status==='running')){
   polls[job.id]=(polls[job.id]||0)+1
   if(polls[job.id]<2)continue
   job.status='ready';job.stage='Saved in R2'
   if(job.type==='thinker'&&options.thinkerError){job.status='failed';job.error=options.thinkerError;job.stage='Creative direction failed'}
   else if(job.type==='thinker'){
    job.concept=concept;job.thinkerOutput={...strictOutput,audio_track:{...strictOutput.audio_track,language:job.brief.language,target_duration_seconds:job.brief.duration}};job.prompt=job.thinkerOutput.visual_track.image_prompt
    const p=state.projects.find(p=>p.id===job.projectId)!;p.latestThinkerId=job.id;p.editablePrompt=job.prompt;p.promptSourceId=job.id
   }else if(options.imageError){job.status='failed';job.error=options.imageError;job.stage='Image generation failed'}
   else {job.assetId=aid;job.width=864;job.height=1536;if(!assets.some(a=>a.id===aid))assets.push({id:aid,projectId:pid,name:'synapse-generated.png',mime:'image/png',kind:'image',size:photo.length,createdAt})}
  }
  await route.fulfill({json:{ok:true,value:state}})
 })
 await page.route('**/api/phase1/projects',async route=>{
  const {brief}=route.request().postDataJSON()
  let p=state.projects.find(p=>p.id===pid)
  if(p)p.brief=brief
  else {p={id:pid,name:brief.productName||'New creation',brief,latestThinkerId:null,createdAt,updatedAt:createdAt};state.projects.push(p)}
  await route.fulfill({json:{ok:true,value:p}})
 })
 await page.route('**/api/phase1/prompt',async route=>{
  const {generationId,prompt}=route.request().postDataJSON(),job=state.generations.find(j=>j.id===generationId)!
  const p=state.projects.find(p=>p.id===job.projectId)!;p.editablePrompt=prompt;p.promptSourceId=job.id;if(job.type==='thinker')job.prompt=prompt
  await route.fulfill({json:{ok:true,value:job}})
 })
 await page.route('**/api/thinker',async route=>{
  const body=route.request().postDataJSON();thinkers++
  const job:Phase1Generation={id:'thinker-'+thinkers,projectId:pid,type:'thinker',status:'running',stage:'Building your creative direction',error:null,brief:body.brief,prompt:'',concept:null,thinkerModel:state.models.thinker,imageModel:state.models.image,assetId:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}
  state.generations.push(job);await route.fulfill({json:{ok:true,value:job}})
 })
 await page.route('**/api/images/generate',async route=>{
  const body=route.request().postDataJSON();images++;lastImage=body
  const brief=state.projects[0]?.brief||{...EMPTY_PHASE1_BRIEF}
  const job:Phase1Generation={id:'image-'+images,projectId:pid,type:'image',status:'running',stage:'Creating your image',error:null,brief:{...brief,format:body.format},prompt:body.prompt,concept,thinkerOutput:strictOutput,thinkerModel:state.models.thinker,imageModel:state.models.image,assetId:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}
  state.generations.push(job);await route.fulfill({json:{ok:true,value:job}})
 })

 const phase2:any={speechMethods:{
  kling_lipsync:{status:'ready'},
  kling_native:{status:'ready'},
  avatar:options.avatarEnabled?{status:'ready'}:{status:'disabled',reason:'Kling Avatar is disabled for this workspace.'},
  legacy_lipsync:options.legacyEnabled?{status:'ready'}:{status:'disabled',reason:'Kling 3.0 + lip sync is disabled for this workspace.'},
 },brollModel:'kling-4.0-flash',brollModelError:null,avatarEnabled:options.avatarEnabled??false,projectDuration:5,projectLanguage:'en',mock:options.phase2Mock??false,voiceConfigured:true,voiceProviderConfigured:true,openAiVoiceConfigured:true,defaultVoiceConfigured:true,videoConfigured:true,motionPromptConfigured:true,voices:[],videos:[]}
 let voiceSubmits=0,videoSubmits=0,finishSubmits=0,creditChecks=0,lastVideoInput:any=null
 const credits={configured:true,mock:false,packages:[{name:'Fixture Flagship',tier:'flagship',status:'online',models:'Available only for Kling 4.0 and Kling 4.0 Flash',remaining:52,total:64}]}
 credits.packages.push({name:'Fixture Lip Sync',tier:'general',status:'online',models:'Lip Sync and Face Recognition',remaining:2,total:12})
 if(options.avatarEnabled)credits.packages.push({name:'Fixture Video General',tier:'general',status:'online',models:'Avatar',remaining:12,total:64})
 if(options.phase2ExistingVideo){
  phase2.voices.push({id:'voice-old',projectId:pid,status:'completed',mock:false,createdAt:'2026-10-01T00:00:00.000Z',language:'en',durationSeconds:5,audioKey:'old.mp3',wordTimestamps:[{word:'Older',start:0,end:5}]})
  phase2.videos.push({id:'video-old',route:'kling_lipsync',projectId:pid,status:'completed',mock:false,createdAt:'2026-10-01T00:00:00.000Z',imageGenerationId:'image-1',voiceoverGenerationId:'voice-old',duration:5,finalKey:'old.mp4',finalUrl:'/api/video/video-old/final'})
 }
 if(options.avatarFinishableVideo){
  phase2.videos.unshift({id:'avatar-saved',route:'avatar',projectId:pid,status:'failed',mock:false,imageGenerationId:'image-1',voiceoverGenerationId:'voice-old',duration:5.36,avatarTaskId:'fixture-avatar-task',avatarAttemptedAt:'2026-11-08T19:12:21.543Z',providerSourceKey:'provider.mp4',error:'Kling returned 7.20s; the requested video is 5.36s (±0.30s).'})
 }
 if(options.silentFinishableVideo){
  phase2.videos.unshift({id:'flash-saved',route:'broll',motionModel:'kling-4.0-flash',projectId:pid,status:'failed',mock:false,imageGenerationId:'image-1',voiceoverGenerationId:'',duration:5,motionTaskId:'fixture-flash-task',motionAttemptedAt:'2026-11-14T00:00:00Z',error:'Kling added native audio to the silent motion MP4.'})
 }
 if(options.phase2){
  await page.route('**/api/video/kling/readiness',r=>{
   creditChecks++
   return r.fulfill({json:{ok:true,value:credits}})
  })
  await page.route('**/api/phase2?*',r=>r.fulfill({json:{ok:true,value:phase2}}))
  await page.route('**/api/voiceover',async r=>{
   voiceSubmits++;const input=r.request().postDataJSON()
   const voice={...input,id:'voice-'+voiceSubmits,status:'queued',mock:phase2.mock,createdAt:new Date().toISOString(),wordTimestamps:[],targetDuration:5}
   phase2.voices.unshift(voice);await r.fulfill({json:{ok:true,value:voice}})
  })
  await page.route('**/api/voiceover/status/*',async r=>{
   const voice=phase2.voices[0];Object.assign(voice,options.voiceError&&voice.provider!=='openai'?{status:'failed',error:options.voiceError}:{status:'completed',durationSeconds:5,audioKey:'fixture.mp3',audioUrl:'/api/voiceover/'+voice.id+'/audio',wordTimestamps:[{word:'Fixture',start:0,end:5}]});await r.fulfill({json:{ok:true,value:voice}})
  })
  await page.route('**/api/video/generate',async r=>{
   videoSubmits++;const input=r.request().postDataJSON();lastVideoInput=input
   const video={...input,id:'video-'+videoSubmits,status:'queued',mock:phase2.mock}
   phase2.videos.unshift(video);await r.fulfill({json:{ok:true,value:video}})
  })
  await page.route('**/api/video/finish',async r=>{
   finishSubmits++;const {jobId}=r.request().postDataJSON();const video=phase2.videos.find((v:any)=>v.id===jobId);video.status='saving_video';video.error=null;await r.fulfill({json:{ok:true,value:video}})
  })
  await page.route('**/api/video/status/*',async r=>{
   const video=phase2.videos[0],steps=video.route==='avatar'||video.route==='kling_native'?['queued','generating_motion','saving_video','completed']:video.route==='broll'?['queued','generating_motion','saving_video','completed']:['queued','generating_motion','motion_ready','lip_syncing','saving_video','completed']
   video.status=options.videoError?'failed':steps[Math.min(steps.length-1,steps.indexOf(video.status)+1)]
   if(options.videoError)video.error=options.videoError
   if(video.status==='completed'){video.finalKey='fixture.mp4';video.finalUrl='/api/video/'+video.id+'/final';if(video.route==='avatar')video.videoFinishing={sourceDuration:7.2,finalDuration:5.4,audioDuration:5.387,removedTailSeconds:1.8,method:'mp4-presentation-trim'}}
   await r.fulfill({json:{ok:true,value:video}})
  })
  await page.route('**/api/voiceover/*/audio',async r=>r.fulfill({contentType:'audio/mpeg',body:await readFile('tests/fixtures/phase2-voice.mp3')}))
  await page.route('**/api/video/*/final*',async r=>r.fulfill({contentType:'video/mp4',headers:r.request().url().includes('download')?{'Content-Disposition':'attachment; filename="fixture.mp4"'}:{},body:await readFile('tests/fixtures/phase2-final.mp4')}))
 }
 return {state,assets,phase2,credits,counts:()=>({thinkers,images,lastImage,voiceSubmits,videoSubmits,finishSubmits,creditChecks,lastVideoInput})}
}
async function brief(page:Page){
 await page.getByLabel('Product name',{exact:true}).fill('Skincare serum')
 await page.getByLabel('Product description').fill('Glass serum bottle. Preserve the original label.')
 await page.getByLabel('What do you want to create?').fill('Create a premium UGC advertising image of a woman naturally presenting a skincare serum.')
 await page.getByLabel('Target audience').fill('People looking for a simple skincare routine')
 await page.getByRole('button',{name:'Story / Reel 9:16',exact:true}).click()
}

const generateDirection=(page:Page)=>page.getByRole('button',{name:'Generate Creative Direction',exact:true})
const generateImage=(page:Page)=>page.getByRole('region',{name:'Project Brief'}).getByRole('button',{name:'Generate Image',exact:true})
async function makeDirection(page:Page,duration?:string){
 await brief(page);if(duration)await page.getByLabel('Script duration',{exact:true}).selectOption(duration);await generateDirection(page).click()
 await expect(page.getByText('Synapse is building your creative direction…')).toBeVisible()
 await expect(page.getByText('Thinker generated ✓',{exact:true})).toBeVisible({timeout:20000})
 await expect(generateImage(page)).toBeEnabled()
}
test('primary action advances from direction to image, restores output and supports download and variation',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
 const app=await fixture(page);await page.goto('/');await makeDirection(page)
 expect(app.counts().thinkers).toBe(1);expect(app.counts().images).toBe(0)
 await expect(page.getByRole('tab',{name:'Visual Direction',exact:true})).toHaveAttribute('aria-selected','true')
 await expect(page.getByLabel('Image prompt',{exact:true})).not.toBeVisible()
 await page.getByText('Advanced Prompt',{exact:true}).click()
 await page.getByLabel('Image prompt',{exact:true}).fill('Edited vertical serum composition with warm daylight.')
 await generateImage(page).click()
 await expect(page.getByRole('heading',{name:'Creating your image…'})).toBeVisible()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 expect(app.counts()).toMatchObject({thinkers:1,images:1,lastImage:{prompt:'Edited vertical serum composition with warm daylight.',format:'story'}})
 expect(app.counts().lastImage).not.toHaveProperty('duration')
 await page.reload()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible()
 await expect(generateImage(page)).toBeEnabled()
 const download=page.waitForEvent('download')
 await page.getByRole('button',{name:'Download',exact:true}).click()
 expect((await download).suggestedFilename()).toBe('synapse-generated.png')
 await page.getByRole('button',{name:'Create variation',exact:true}).click()
 await expect(page.getByLabel('Image prompt',{exact:true})).toHaveValue('Edited vertical serum composition with warm daylight.')
 await generateImage(page).click()
 await expect.poll(()=>app.counts().images).toBe(2)
 expect(app.counts().lastImage.action).toBe('variation');expect(app.counts().thinkers).toBe(1)
 await expect(page.getByRole('button',{name:'Create variation',exact:true})).toBeEnabled({timeout:20000})
 await page.getByRole('navigation',{name:'Creation progress'}).getByRole('button',{name:/Export/}).click()
 const exported=page.waitForEvent('download');await page.getByRole('button',{name:'Export PNG',exact:true}).click()
 expect((await exported).suggestedFilename()).toBe('synapse-1080x1920.png')
 await page.getByRole('button',{name:'New creation',exact:true}).click()
 await expect(page.getByLabel('What do you want to create?')).toBeEmpty()
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Assets',exact:true}).click()
 await expect(page.getByRole('button',{name:'Download',exact:true})).toBeVisible()
 expect(errors).toEqual([])
})
test('typed input, uploads, editable script drafts, refinement and readable errors preserve existing contracts',async({page})=>{
 const app=await fixture(page,{imageError:'OpenAI: insufficient_quota. Check the API account billing and project budget.'})
 let submitted:any
 page.on('request',r=>{if(r.url().endsWith('/api/thinker'))submitted=r.postDataJSON()})
 await page.goto('/');await brief(page)
 await page.getByLabel('Language',{exact:true}).selectOption('ar-MA')
 await page.getByLabel('Script duration').selectOption('10')
 await page.getByLabel('Presenter gender').selectOption('woman')
 await page.getByLabel('Environment',{exact:true}).selectOption('home')
 const photo=await readFile('src/renderer/public/samples/sample-product.png')
 await page.getByLabel('Upload product images').setInputFiles({name:'serum.png',mimeType:'image/png',buffer:photo})
 await expect(page.getByRole('button',{name:'Preview uploaded serum.png'})).toBeVisible()
 await generateDirection(page).click();await expect(generateImage(page)).toBeEnabled({timeout:20000})
 expect(submitted.input).toMatchObject({format:'9:16',duration:10,language:'ar-MA',creatorGender:'woman',environment:'home'})
 await page.getByRole('tab',{name:'Script',exact:true}).click()
 await expect(page.getByLabel('Video Script',{exact:true})).toBeEditable()
 await page.getByLabel('Video Script',{exact:true}).fill('My edited script stays in this browser.')
 await expect(page.getByText('Draft saved in this browser',{exact:true})).toBeVisible()
 await page.reload();await page.getByRole('tab',{name:'Script',exact:true}).click()
 await expect(page.getByLabel('Video Script',{exact:true})).toHaveValue('My edited script stays in this browser.')
 await page.getByRole('button',{name:'Reset script',exact:true}).click()
 await expect(page.getByLabel('Video Script',{exact:true})).toHaveValue(strictOutput.audio_track.video_script)
 await page.getByRole('button',{name:'Refine',exact:true}).click()
 await page.getByLabel('What would you like to change?').fill('Keep the product closer to the camera.')
 await page.getByRole('button',{name:'Apply refinement',exact:true}).click()
 await expect(generateImage(page)).toBeEnabled({timeout:20000})
 expect(submitted.action).toBe('improve');expect(submitted.prompt).toContain('Keep the product closer to the camera.')
 expect(app.counts().thinkers).toBe(2);expect(app.counts().images).toBe(0)
 await generateImage(page).click()
 await expect(page.getByRole('alert')).toContainText('generation limit',{timeout:20000})
 await expect(page.getByRole('alert')).not.toContainText('OpenAI')
 expect(app.counts().lastImage.productIds).toEqual([aid])
})
test('desktop, tablet and mobile keep visual hierarchy, empty states and future controls honest',async({page})=>{
 const app=await fixture(page);await page.goto('/')
 const future=page.getByRole('navigation',{name:'Creation progress'})
 for(const name of ['Compose']){
  const button=future.getByRole('button',{name:new RegExp(name)})
  await expect(button).toHaveAttribute('aria-disabled','true')
  await button.dispatchEvent('click')
  await expect(page.getByText(name+' · Coming next.',{exact:true})).toBeVisible()
 }
 await expect(future.getByRole('button',{name:/Export/})).toHaveAttribute('aria-disabled','true')
 await expect(page.getByRole('button',{name:/UGC Video Studio/})).toBeEnabled()
 await page.getByRole('button',{name:/UGC Video Studio/}).dispatchEvent('click')
 await expect(page.getByRole('region',{name:'Video workspace'})).toBeVisible()
 await page.getByRole('button',{name:'Image Studio',exact:true}).click()
 for(const name of ['Dismiss studio notice','Dismiss notice']){const button=page.getByRole('button',{name,exact:true});if(await button.isVisible())await button.click()}
 for(const size of [{width:1366,height:768},{width:1440,height:900},{width:820,height:1180},{width:390,height:844}]){
  await page.setViewportSize(size);await page.evaluate(()=>document.fonts.ready)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width)
  if(size.width>=1080){const box=await generateDirection(page).boundingBox();expect(box!.y+box!.height).toBeLessThanOrEqual(size.height)}
  await page.screenshot({path:'artifacts/screenshots/pipeline-empty-'+size.width+'x'+size.height+'.png',fullPage:true})
 }
 expect(app.counts().thinkers).toBe(0);expect(app.counts().images).toBe(0)
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Projects'}).click()
 await expect(page.getByText('Room for your next great idea.')).toBeVisible()
 await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Brand Kit'}).click()
 await expect(page.getByText(/Brand Kit is planned/)).toBeVisible()
})
test('fixture screenshots show a large visual and compact prompt at every viewport',async({page})=>{
 await fixture(page);await page.goto('/');await makeDirection(page)
 await page.getByRole('tab',{name:'Concept',exact:true}).click()
 await page.screenshot({path:'artifacts/screenshots/pipeline-concept-fixture.png',fullPage:true})
 await page.getByRole('tab',{name:'Script',exact:true}).click()
 await page.screenshot({path:'artifacts/screenshots/pipeline-script-fixture.png',fullPage:true})
 await page.getByRole('tab',{name:'Visual Direction',exact:true}).click();await generateImage(page).click()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 // These pictures use API fixtures and are never evidence of a live generated image.
 for(const size of [{width:1366,height:768},{width:1440,height:900},{width:820,height:1180},{width:390,height:844}]){
  await page.setViewportSize(size);await page.evaluate(()=>document.fonts.ready)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width)
  const canvas=await page.locator('.preview-frame').boundingBox();expect(canvas!.height).toBeGreaterThan(160)
  await expect(page.getByLabel('Image prompt',{exact:true})).not.toBeVisible()
  await page.screenshot({path:'artifacts/screenshots/pipeline-image-fixture-'+size.width+'x'+size.height+'.png',fullPage:true})
 }
})

test('voice and video require explicit clicks, preserve script approval and play saved media',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
 const app=await fixture(page,{phase2:true,legacyEnabled:true});await page.goto('/');await makeDirection(page,'5')
 await generateImage(page).click()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 const nav=page.getByRole('navigation',{name:'Creation progress'})
 await nav.getByRole('button',{name:/Voice/}).click()
 const panel=page.getByRole('region',{name:'Voice workspace'})
 await expect(panel.getByLabel('Script to approve')).not.toBeEmpty()
 await expect(panel.getByText('Workspace voice selected. Your configured ElevenLabs voice will be used automatically.')).toBeVisible()
 await expect(panel.getByLabel('Custom voice ID')).not.toBeVisible()
 await expect(panel.getByRole('button',{name:'Generate Voice',exact:true})).toBeDisabled()
 expect(app.counts().voiceSubmits).toBe(0);expect(app.counts().videoSubmits).toBe(0)
 await panel.getByLabel('Script to approve').fill('This is the approved test script.')
 await panel.getByLabel('I approve this script for voice generation.').check()
 await panel.getByRole('button',{name:'Generate Voice',exact:true}).evaluate((button:HTMLButtonElement)=>{button.click();button.click()})
 await expect(panel.getByText('Voice ready',{exact:true})).toBeVisible({timeout:15000})
 await expect.poll(()=>panel.locator('audio').evaluate((el:HTMLAudioElement)=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(1)
 await panel.locator('audio').evaluate((el:HTMLAudioElement)=>el.play())
 await expect.poll(()=>panel.locator('audio').evaluate((el:HTMLAudioElement)=>el.currentTime)).toBeGreaterThan(0)
 await panel.locator('audio').evaluate((el:HTMLAudioElement)=>el.pause())
 await expect.poll(()=>panel.locator('.panel-scroll').evaluate(el=>el.scrollTop)).toBe(0)
 await panel.getByLabel('Script to approve').fill('This is the edited approved test script.')
 await expect(panel.getByLabel('I approve this script for voice generation.')).not.toBeChecked()
 await panel.getByLabel('I approve this script for voice generation.').check()
 await panel.getByRole('button',{name:'Regenerate Voice',exact:true}).click()
 await expect(panel.getByText('Voice ready',{exact:true})).toBeVisible({timeout:15000})
 await page.screenshot({path:'artifacts/screenshots/phase2-voice-fixture.png',fullPage:true})
 await page.evaluate(()=>localStorage.clear())
 await page.reload()
 await nav.getByRole('button',{name:/Voice/}).click()
 await expect(page.getByLabel('Script to approve')).toHaveValue('This is the edited approved test script.')
 expect(app.counts().voiceSubmits).toBe(2)
 await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click()
 const video=page.getByRole('region',{name:'Video workspace'})
 await video.getByLabel('Video method').selectOption('kling_lipsync')
 await expect(video.getByLabel('Video length')).toHaveCount(0)
 await expect(video.getByRole('button',{name:'Generate Video',exact:true})).toBeEnabled()
 expect(app.counts().videoSubmits).toBe(0)
 await video.getByRole('button',{name:'Generate Video',exact:true}).click()
 await expect.poll(()=>app.counts().lastVideoInput?.route).toBe('kling_lipsync')
 await expect(video.getByRole('status')).toHaveText('Video ready',{timeout:25000})
 await expect.poll(()=>video.locator('video').evaluate((el:HTMLVideoElement)=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(1)
 await video.locator('video').evaluate((el:HTMLVideoElement)=>el.play())
 await expect.poll(()=>video.locator('video').evaluate((el:HTMLVideoElement)=>el.currentTime)).toBeGreaterThan(0)
 const download=page.waitForEvent('download');await video.getByRole('link',{name:'Download MP4'}).click();await download
 expect(app.counts().voiceSubmits).toBe(2);expect(app.counts().videoSubmits).toBe(1)
 await page.setViewportSize({width:1366,height:768})
 await expect(video.locator('video')).toBeInViewport({ratio:1})
 await expect(video.getByRole('link',{name:'Download MP4'})).toBeInViewport({ratio:1})
 await page.screenshot({path:'artifacts/screenshots/phase2-video-fixture.png',fullPage:true})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366)
 await page.setViewportSize({width:390,height:844})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
 expect(errors).toEqual([])
})

test('new voice changes the video action and is used for the next video',async({page})=>{
 const app=await fixture(page,{phase2:true,phase2ExistingVideo:true,legacyEnabled:true});await page.goto('/');await makeDirection(page,'5')
 await expect(generateImage(page)).toBeEnabled({timeout:20000})
 const direction=app.state.generations.find(j=>j.type==='thinker'&&j.status==='ready')!
 app.state.generations.push({id:'image-1',projectId:pid,type:'image',status:'ready',stage:'Saved in R2',error:null,brief:{...direction.brief,format:'story'},prompt:'Fixture image prompt',concept,thinkerOutput:direction.thinkerOutput,thinkerModel:direction.thinkerModel,imageModel:direction.imageModel,assetId:aid,width:864,height:1536,createdAt:new Date(Date.now()+1000).toISOString(),updatedAt:new Date(Date.now()+1000).toISOString()})
 app.assets.push({id:aid,projectId:pid,name:'fixture.png',mime:'image/png',kind:'image',size:1024,createdAt})
 await page.getByRole('button',{name:'Refresh studio'}).click()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 const nav=page.getByRole('navigation',{name:'Creation progress'})
 await nav.getByRole('button',{name:/Voice/}).click()
 const voicePanel=page.getByRole('region',{name:'Voice workspace'})
 await expect(voicePanel.getByRole('button',{name:'Regenerate Voice',exact:true})).toBeDisabled()
 await voicePanel.getByLabel('Script to approve').fill('A newly approved voiceover for the product.')
 await voicePanel.getByLabel('I approve this script for voice generation.').check()
 await expect(voicePanel.getByRole('button',{name:'Regenerate Voice',exact:true})).toBeEnabled()
 await voicePanel.getByRole('button',{name:'Regenerate Voice',exact:true}).click()
 await expect(voicePanel.getByText('Voice ready',{exact:true})).toBeVisible({timeout:15000})
 await page.getByRole('navigation',{name:'Creation progress'}).getByRole('button',{name:/Thinker/}).click()
 await page.getByRole('tab',{name:'Script',exact:true}).click()
 const thinkerPrompt=page.getByLabel('Prompt',{exact:true}),thinkerNegative=page.getByLabel('Negative prompt',{exact:true})
 await expect(thinkerPrompt).toHaveValue(DEFAULT_MOTION_DIRECTION_PROMPT)
 await expect(thinkerNegative).toHaveValue(DEFAULT_MOTION_NEGATIVE_PROMPT)
 await thinkerPrompt.fill('Creator steadies the product and gives one soft blink.')
 await thinkerNegative.fill('warped hands, shifting label, camera shake')
 await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click()
 const video=page.getByRole('region',{name:'Video workspace'})
 await video.getByLabel('Video method').selectOption('kling_lipsync')
 await expect(video.getByLabel('Prompt',{exact:true})).toHaveValue('Creator steadies the product and gives one soft blink.')
 await expect(video.getByLabel('Negative prompt',{exact:true})).toHaveCount(0)
 await expect(video.getByText('This video uses a different recording. Generate with New Voice uses the selected ElevenLabs recording.')).toBeVisible()
 await expect(video.getByRole('button',{name:'Generate with New Voice',exact:true})).toBeEnabled()
 await video.getByRole('button',{name:'Generate with New Voice',exact:true}).click()
 await expect(video.getByRole('status')).toHaveText('Video ready',{timeout:25000})
 expect(app.counts().lastVideoInput.voiceoverGenerationId).toBe('voice-1')
 expect(app.counts().lastVideoInput.motionPrompt).toBe('Creator steadies the product and gives one soft blink.')
 expect(app.counts().lastVideoInput).not.toHaveProperty('negativePrompt')
 expect(app.counts().videoSubmits).toBe(1)
})
test('mock voice and video are labeled simulations and never pretend media was generated',async({page})=>{
 const app=await fixture(page,{phase2:true,phase2Mock:true});await page.goto('/');await makeDirection(page,'5');
 await generateImage(page).click();await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000});
 await page.getByRole('navigation',{name:'Creation progress'}).getByRole('button',{name:/Voice/}).click();
 const panel=page.getByRole('region',{name:'Voice workspace'});
 await panel.getByLabel('I approve this script for voice generation.').check();
 await panel.getByRole('button',{name:'Run voice simulation',exact:true}).click();
 await expect(panel.getByRole('status')).toHaveText('Voice simulation complete — no audio generated',{timeout:15000});
 await expect(panel.locator('audio')).toHaveCount(0);
 await expect(panel.getByRole('button',{name:'Regenerate Voice',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click();
 const video=page.getByRole('region',{name:'Video workspace'});
 await video.getByLabel('Video method').selectOption('kling_native')
 await video.getByLabel('I approve this script for Kling to speak.').check()
 await video.getByRole('button',{name:'Run video simulation',exact:true}).click();
 await expect(video.getByRole('status')).toHaveText('Video simulation complete — no MP4 generated',{timeout:25000});
 await expect(video.locator('video')).toHaveCount(0);await expect(video.getByRole('link',{name:'Download MP4'})).toHaveCount(0);
 expect(app.counts().voiceSubmits).toBe(1);expect(app.counts().videoSubmits).toBe(1);
});

test('failed voice exposes the safe server error and blocks the saved-voice route or claims ready',async({page})=>{
 const app=await fixture(page,{phase2:true,legacyEnabled:true,voiceError:'ElevenLabs returned HTTP 401 (invalid_api_key). Check key permissions.'})
 await page.goto('/');await makeDirection(page,'5');await generateImage(page).click()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 await page.getByRole('navigation',{name:'Creation progress'}).getByRole('button',{name:/Voice/}).click()
 const panel=page.getByRole('region',{name:'Voice workspace'})
 await expect(panel.getByText('No voice generated yet.',{exact:true})).toBeVisible()
 await panel.getByLabel('I approve this script for voice generation.').check()
 await panel.getByRole('button',{name:'Generate Voice',exact:true}).click()
 await expect(panel.getByRole('status')).toHaveText('Voice needs attention',{timeout:15000})
 await expect(panel.getByRole('alert')).toContainText('invalid_api_key')
 await expect(panel.locator('audio')).toHaveCount(0)
 await expect(panel.getByText('Voice ready',{exact:true})).toHaveCount(0)
 await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click()
 await page.getByLabel('Video method').selectOption('kling_lipsync')
 await expect(page.getByRole('button',{name:'Generate Video',exact:true})).toBeDisabled()
 expect(app.counts().voiceSubmits).toBe(1);expect(app.counts().videoSubmits).toBe(0)
})

test('Native audio defaults and the optional Kling route submits the chosen original recording once',async({page})=>{
 const app=await fixture(page,{phase2:true,phase2ExistingVideo:true,avatarEnabled:true})
 const old=app.phase2.voices[0]
 app.phase2.voices.unshift(
  {...old,id:'voice-openai',provider:'openai',createdAt:'2026-11-15T00:00:00.000Z'},
  {...old,id:'voice-recent',provider:'elevenlabs',createdAt:'2026-11-14T00:00:00.000Z'},
 )
 await page.addInitScript(projectId=>{
  localStorage.setItem('synapse.video-method-v1.'+projectId,'kling_native')
  localStorage.setItem('synapse.video-duration.'+projectId,'7')
 },pid)
 await page.goto('/');await makeDirection(page,'5');await generateImage(page).click();await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000});await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click();
 const video=page.getByRole('region',{name:'Video workspace'})
 await expect(video.getByLabel('Video method')).toHaveValue('kling_native')
 await video.getByLabel('Video method').selectOption('kling_lipsync')
 await expect(video.getByLabel('Video length')).toHaveCount(0)
 await expect(video.getByLabel('Negative prompt',{exact:true})).toHaveCount(0)
 const recordings=video.getByRole('combobox',{name:'ElevenLabs recording',exact:true})
 await expect(recordings).toHaveValue('voice-recent')
 await expect(recordings.locator('option')).toHaveCount(2)
 await recordings.selectOption('voice-old')
 await expect(video.getByLabel('Selected ElevenLabs recording')).toHaveAttribute('src','/api/voiceover/voice-old/audio')
 expect(app.counts()).toMatchObject({voiceSubmits:0,videoSubmits:0})
 const generate=video.getByRole('button',{name:'Generate Updated Video',exact:true})
 await expect(generate).toBeEnabled()
 await generate.evaluate((button:HTMLButtonElement)=>{button.click();button.click()})
 await expect.poll(()=>app.counts().lastVideoInput).toMatchObject({expectedEndpoint:'/image-to-video/kling-4.0'})
 expect(app.counts().lastVideoInput).not.toHaveProperty('approvedScript')
 expect(app.counts().voiceSubmits).toBe(0)
 await expect(video.locator('video')).toHaveAttribute('src','/api/video/video-1/final',{timeout:20000});await expect(video.getByRole('status')).toHaveText('Video ready');expect(app.counts().lastVideoInput).toMatchObject({route:'kling_lipsync',voiceoverGenerationId:'voice-old',imageGenerationId:'image-1'});expect(app.counts().lastVideoInput).not.toHaveProperty('duration');expect(app.counts().videoSubmits).toBe(1);await expect(video.locator('video')).toBeVisible();await expect(video.getByText('Syncing voice',{exact:true})).toBeVisible();
 await expect.poll(()=>video.locator('video').evaluate((el:HTMLVideoElement)=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(1);
 await video.locator('video').evaluate((el:HTMLVideoElement)=>el.play());await expect.poll(()=>video.locator('video').evaluate((el:HTMLVideoElement)=>el.currentTime)).toBeGreaterThan(0);await video.locator('video').evaluate((el:HTMLVideoElement)=>el.pause());
 const download=page.waitForEvent('download');await video.getByRole('link',{name:'Download MP4'}).click();await download;
 for(const size of [{width:1366,height:768},{width:1440,height:900},{width:390,height:844}]){await page.setViewportSize(size);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);await page.screenshot({path:'artifacts/screenshots/kling-recording-fixture-'+size.width+'x'+size.height+'.png',fullPage:true})}
});

test('recording mode allows one explicit attempt when lip-sync coverage is unverified',async({page})=>{
 const app=await fixture(page,{phase2:true,phase2ExistingVideo:true})
 app.credits.packages.splice(1)
 await page.goto('/');await makeDirection(page,'5');await generateImage(page).click();await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click()
 const panel=page.getByRole('region',{name:'Video workspace'})
 await panel.getByLabel('Video method').selectOption('kling_lipsync')
 await expect(panel.getByText(/has not confirmed credit coverage/)).toBeVisible()
 const warning=panel.getByRole('note')
 await expect(warning).toContainText('up to 5.55 Kling units')
 await expect(warning).toContainText('even if lip sync fails')
 const attempt=panel.getByRole('button',{name:'Try Kling Lip Sync once'})
 await expect(attempt).toBeEnabled()
 expect(app.counts().videoSubmits).toBe(0)
 await attempt.evaluate((button:HTMLButtonElement)=>{button.click();button.click()})
 await expect.poll(()=>app.counts().lastVideoInput).toMatchObject({route:'kling_lipsync',lipSyncApproved:true,unverifiedLipSyncEstimate:5.55,voiceoverGenerationId:'voice-old'})
 expect(app.counts().videoSubmits).toBe(1)
})

test('failed saved Avatar can be finished with no generation call and no duplicate finish request',async({page})=>{
 const app=await fixture(page,{phase2:true,phase2ExistingVideo:true,avatarEnabled:true,avatarFinishableVideo:true});await page.goto('/');await makeDirection(page,'5');await generateImage(page).click();await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000});await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click();
 const video=page.getByRole('region',{name:'Video workspace'});
 await expect(video.getByText('Previous attempt failed',{exact:true})).toBeVisible();expect(app.counts().finishSubmits).toBe(0)
 await video.getByRole('button',{name:'Finish saved video',exact:true}).evaluate((button:HTMLButtonElement)=>{button.click();button.click()});await expect(video.getByRole('status')).toHaveText('Video ready',{timeout:20000});await expect(video.locator('video')).toHaveAttribute('src','/api/video/avatar-saved/final');expect(app.counts().finishSubmits).toBe(1);expect(app.counts().videoSubmits).toBe(0);await expect(video.getByRole('alert')).toHaveCount(0);
});

test('Kling Lip Sync provider failure stays failed without automatic retries or legacy fallback',async({page})=>{
 const app=await fixture(page,{phase2:true,phase2ExistingVideo:true,avatarEnabled:true,videoError:'Kling could not complete this task: provider capacity unavailable. No retry was made.'});await page.goto('/');await makeDirection(page,'5');await generateImage(page).click();await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000});await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click();
 const video=page.getByRole('region',{name:'Video workspace'});
 await video.getByLabel('Video method').selectOption('kling_lipsync');await video.getByRole('button',{name:'Generate Updated Video',exact:true}).click();await expect(video.getByRole('status')).toHaveText('Video needs attention',{timeout:15000});await expect(video.getByRole('alert')).toContainText('provider capacity unavailable');await expect(video.getByText('Previous saved video',{exact:true})).toBeVisible();await expect(video.locator('video')).toHaveAttribute('src','/api/video/video-old/final');await expect(video.getByRole('button',{name:'Finish saved video',exact:true})).toHaveCount(0);await video.getByRole('button',{name:'Refresh',exact:true}).click();expect(app.counts().videoSubmits).toBe(1);expect(app.counts().lastVideoInput.route).toBe('kling_lipsync');expect(app.counts().finishSubmits).toBe(0);
});

test('Darija native speech shows the actual rejection from Kling',async({page})=>{
 const error="Kling returned HTTP 400 (1201): This dialogue language was rejected for native speech. No automatic retry was made."
 const app=await fixture(page,{phase2:true,videoError:error})
 app.phase2.projectLanguage='ar-MA'
 await page.goto('/')
 await page.getByLabel('Language',{exact:true}).selectOption('ar-MA')
 await makeDirection(page,'5');await generateImage(page).click()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click()
 const video=page.getByRole('region',{name:'Video workspace'})
 const method=video.getByLabel('Video method')
 await expect(method).toHaveValue('kling_native')
 await method.selectOption('kling_native')
 await expect(method.locator('option')).toHaveText(['Kling 4.0 Native Audio','Kling 4.0 + Kling Lip Sync'])
 await expect(video.getByText('Darija pronunciation and lip sync in Kling native speech are unverified.')).toBeVisible()
 await video.getByLabel('Spoken script').fill(darijaScript)
 const generate=video.getByRole('button',{name:'Generate Video',exact:true})
 await expect(generate).toBeDisabled()
 await video.getByLabel('I approve this script for Kling to speak.').check()
 expect(app.counts()).toMatchObject({videoSubmits:0,voiceSubmits:0})
 await generate.click()
 await expect(video.getByRole('status')).toHaveText('Video needs attention',{timeout:20000})
 await expect(video.getByRole('alert')).toHaveText(error)
 await expect(video.locator('video')).toHaveCount(0)
 await video.getByRole('button',{name:'Refresh',exact:true}).click()
 expect(app.counts()).toMatchObject({videoSubmits:1,voiceSubmits:0})
 expect(app.counts().lastVideoInput).toMatchObject({route:'kling_native',motionModel:'kling-4.0',expectedEndpoint:'/omni-video/kling-4.0',approvedScript:darijaScript})
 expect(app.counts().lastVideoInput).not.toHaveProperty('voiceoverGenerationId')
})


test('OpenAI voice remains selectable after an ElevenLabs billing failure',async({page})=>{
 const app=await fixture(page,{phase2:true,voiceError:'ElevenLabs returned HTTP 401 (payment_issue): Invoice unpaid.'})
 await page.goto('/');await makeDirection(page,'5');await generateImage(page).click()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 await page.getByRole('navigation',{name:'Creation progress'}).getByRole('button',{name:/Voice/}).click()
 const panel=page.getByRole('region',{name:'Voice workspace'}),approve=panel.getByLabel('I approve this script for voice generation.')
 await approve.check();await panel.getByRole('button',{name:'Generate Voice',exact:true}).click()
 await expect(panel.getByRole('alert')).toContainText('payment_issue',{timeout:15000})
 await panel.getByLabel('Voice provider').selectOption('openai')
 expect(app.counts().voiceSubmits).toBe(1);await expect(approve).not.toBeChecked()
 await approve.check();await panel.getByRole('button',{name:'Generate Voice',exact:true}).click()
 await expect(panel.getByRole('status')).toHaveText('Voice ready',{timeout:15000})
 await expect(panel.locator('audio')).toHaveAttribute('src','/api/voiceover/voice-2/audio')
 await expect.poll(()=>panel.locator('audio').evaluate((audio:HTMLAudioElement)=>audio.readyState)).toBeGreaterThanOrEqual(1)
 expect(app.counts().voiceSubmits).toBe(2)
})

for(const failure of ['thinker','image'] as const){
 test('expired OpenAI credential in '+failure+' is not shown as a session failure',async({page})=>{
  const error='OpenAI rejected the configured server credential. Your API key has expired. Create a new API key to continue.'
  const app=await fixture(page,failure==='thinker'?{thinkerError:error}:{imageError:error})
  await page.goto('/')
  if(failure==='thinker'){await brief(page);await generateDirection(page).click()}
  else{await makeDirection(page);await generateImage(page).click()}
  await expect(page.getByRole('alert')).toContainText('OpenAI rejected the saved API key because it has expired',{timeout:20000})
  await expect(page.getByRole('alert')).toContainText('OPENAI_API_KEY')
  await expect(page.getByRole('alert')).not.toContainText('sign in')
  for(const viewport of [{width:1440,height:900},{width:1366,height:768}]){
   await page.setViewportSize(viewport)
   const check=page.getByRole('button',{name:'Check status',exact:true})
   await expect(check).toBeInViewport()
   await check.click({timeout:5000})
   await expect(check).toBeEnabled()
  }
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('OpenAI rejected the saved API key because it has expired')
  expect(app.counts().thinkers).toBe(1)
  expect(app.counts().images).toBe(failure==='image'?1:0)
  await page.screenshot({path:'artifacts/screenshots/provider-key-'+failure+'-error-fixture.png',fullPage:true})
 })
}

test('actual Access rejection asks for sign-in without generating',async({page})=>{
 const app=await fixture(page)
 await page.route('**/api/phase1',r=>r.fulfill({status:401,json:{ok:false,error:'Sign in through Cloudflare Access, then reload Synapse.'}}))
 await page.goto('/')
 await expect(page.getByRole('alert')).toContainText('Your private session needs a new sign-in')
 await page.getByRole('button',{name:'Check status',exact:true}).click()
 await expect(page.getByRole('alert')).toContainText('Your private session needs a new sign-in')
 expect(app.counts()).toMatchObject({thinkers:0,images:0,voiceSubmits:0,videoSubmits:0})
})

test('saved Flash audio failure offers storage-only finishing and a real downloadable result',async({page})=>{
 const app=await fixture(page,{phase2:true,silentFinishableVideo:true})
 await page.goto('/');await makeDirection(page);await generateImage(page).click()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 await page.getByRole('navigation',{name:'Creation progress'}).getByRole('button',{name:/Video/}).click()
 await page.getByText('Previous attempt details',{exact:true}).click()
 await expect(page.getByText('Kling added native audio to the silent motion MP4.',{exact:true})).toBeVisible()
 await page.getByRole('button',{name:'Finish saved video',exact:true}).click()
 await expect(page.getByRole('link',{name:'Download MP4'})).toBeVisible({timeout:20000})
 await expect(page.getByRole('region',{name:'Video workspace'}).locator('video')).toHaveAttribute('src','/api/video/flash-saved/final')
 expect(app.counts()).toMatchObject({finishSubmits:1,videoSubmits:0,voiceSubmits:0})
})

test('Darija native speech clears cached B-roll, approves the exact script and plays the new audio-bearing result',async({page})=>{
 const app=await fixture(page,{phase2:true,silentFinishableVideo:true})
 app.phase2.projectLanguage='ar-MA'
 Object.assign(app.phase2.videos[0],{status:'completed',error:null,finalKey:'saved.mp4',finalUrl:'/api/video/flash-saved/final'})
 await page.addInitScript(id=>{
  if(sessionStorage.getItem('seeded-video-method'))return
  localStorage.setItem('synapse.video-method-v1.'+id,'broll')
  localStorage.setItem('synapse.video-duration.'+id,'10')
  sessionStorage.setItem('seeded-video-method','1')
 },pid)
 await page.goto('/')
 await page.getByLabel('Language',{exact:true}).selectOption('ar-MA')
 await makeDirection(page,'5');await generateImage(page).click()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click()
 const video=page.getByRole('region',{name:'Video workspace'})
 const method=video.getByLabel('Video method')
 await expect(method).toHaveValue('kling_native')
 await expect(method.locator('option')).toHaveText(['Kling 4.0 Native Audio','Kling 4.0 + Kling Lip Sync'])
 await expect(video.getByText('Saved result: Kling 4.0 Flash · silent B-roll')).toBeVisible()
 expect(await page.evaluate(id=>localStorage.getItem('synapse.video-method-v1.'+id),pid)).toBeNull()
 expect(await page.evaluate(id=>localStorage.getItem('synapse.video-duration.'+id),pid)).toBeNull()
 expect(app.counts().videoSubmits).toBe(0)
 await method.selectOption('kling_native')
 const script=video.getByLabel('Spoken script'),approve=video.getByLabel('I approve this script for Kling to speak.')
 const generate=video.getByRole('button',{name:'Generate Updated Video',exact:true})
 await expect(generate).toBeDisabled()
 await approve.check()
 await script.fill(darijaScript)
 await expect(script).toHaveValue(darijaScript)
 await expect(approve).not.toBeChecked()
 await approve.check()
 for(const size of [{width:1366,height:768},{width:1440,height:900},{width:390,height:844}]){
  await page.setViewportSize(size)
  await expect(generate).toBeEnabled()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width)
 }
 await page.setViewportSize({width:1440,height:900})
 await generate.evaluate((button:HTMLButtonElement)=>{button.click();button.click()})
 await expect(video.getByRole('status')).toHaveText('Video ready',{timeout:20000})
 expect(app.counts().videoSubmits).toBe(1)
 expect(app.counts().lastVideoInput).toMatchObject({
  route:'kling_native',motionModel:'kling-4.0',expectedEndpoint:'/omni-video/kling-4.0',
  approvedScript:darijaScript,scriptApproved:true,imageGenerationId:'image-1',duration:5,
 })
 expect(app.counts().lastVideoInput).not.toHaveProperty('voiceoverGenerationId')
 await expect(video.locator('video')).toHaveAttribute('src','/api/video/video-1/final',{timeout:30000})
 await expect(video.getByText('Saved result: Kling 4.0 native speech · Kling-generated audio')).toBeVisible()
 const result=video.locator('video')
 await result.evaluate((element:HTMLVideoElement)=>element.play())
 await expect.poll(()=>result.evaluate((element:HTMLVideoElement)=>element.currentTime)).toBeGreaterThan(0)
 const download=page.waitForEvent('download')
 await video.getByRole('link',{name:'Download MP4'}).click();await download
 expect(app.counts().voiceSubmits).toBe(0)
})


test('Kling Lip Sync sends the selected original recording only on an explicit Generate click',async({page})=>{
 const app=await fixture(page,{phase2:true,phase2ExistingVideo:true,avatarEnabled:true})
 await page.goto('/');await makeDirection(page,'5');await generateImage(page).click()
 await expect(page.getByRole('button',{name:'Enlarge generated image'})).toBeVisible({timeout:20000})
 await page.getByRole('button',{name:'UGC Video Studio',exact:true}).click()
 const video=page.getByRole('region',{name:'Video workspace'})
 await video.getByLabel('Video method').selectOption('kling_lipsync')
 await expect(video.getByText(/Kling synchronizes the presenter/)).toBeVisible()
 expect(app.counts().videoSubmits).toBe(0)
 const button=video.getByRole('button',{name:/Generate.*Video|Generate with New Voice/}).first()
 await button.evaluate((el:HTMLButtonElement)=>{el.click();el.click()})
 await expect.poll(()=>app.counts().lastVideoInput).toMatchObject({route:'kling_lipsync',lipSyncApproved:true,motionModel:'kling-4.0',expectedEndpoint:'/image-to-video/kling-4.0',voiceoverGenerationId:expect.any(String)})
 expect(app.counts().videoSubmits).toBe(1)
 await expect(video.locator('video')).toHaveAttribute('src','/api/video/video-1/final',{timeout:25000})
})

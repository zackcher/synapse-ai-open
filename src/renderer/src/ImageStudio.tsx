import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowUpRight, ArrowRight, Check, ImagePlus, Layers3, LockKeyhole, Pencil, Plus, RefreshCw, X } from 'lucide-react'
import type { Asset, Snapshot } from '../../shared/types'
import { IMAGE_FORMATS, type ImageJob } from '../../shared/image'
import { EMPTY_PHASE1_BRIEF, normalizePhase1Brief, projectInputFromBrief, type Phase1Brief, type Phase1Generation, type Phase1Project, type Phase1State, type ThinkerOutput } from '../../shared/phase1'
import type { ThinkerOutput as StrictThinkerOutput } from '../../domain/thinker/thinker.types'
import { api, phase1Request, uploadFiles } from './api'
import { AssetImage, Modal } from './components'
import CreativeBrief from './CreativeBrief'
import VoiceVideoStage from './VoiceVideoStage'
import { StudioProgress, ThinkerWorkspace, CreativePreview, customerError, type StudioSection, type StudioStage, type ThinkerTab } from './StudioWorkspace'
import { exportImage } from './browser-media'

const active=(j:Phase1Generation)=>j.status==='queued'||j.status==='running'
const directionKey=(brief:Phase1Brief)=>JSON.stringify({input:projectInputFromBrief(normalizePhase1Brief(brief)),productIds:[...brief.productIds].sort(),referenceIds:[...brief.referenceIds].sort()})
const freshBrief=():Phase1Brief=>({...EMPTY_PHASE1_BRIEF,productIds:[],referenceIds:[]})
function asImageJob(j:Phase1Generation):ImageJob {
 return {id:j.id,requestId:j.id,projectId:j.projectId,prompt:j.prompt,model:j.imageModel,format:j.brief.format,referenceIds:j.brief.referenceIds,productIds:j.brief.productIds,status:'ready',stage:j.stage,error:j.error,assetId:j.assetId,exportAssetId:j.assetId,generatedWidth:j.width,generatedHeight:j.height,exportMode:'browser-fit',createdAt:j.createdAt,updatedAt:j.updatedAt}
}
export default function ImageStudio({data,refresh,section,onSection,requestedStage,onStageChange}:{data:Snapshot;refresh:()=>Promise<Snapshot>;section:StudioSection;onSection:(s:StudioSection)=>void;requestedStage?:{stage:StudioStage;serial:number}|null;onStageChange?:(s:StudioStage)=>void}) {
 const [stage,setStage]=useState<StudioStage>('Brief'),[tab,setTab]=useState<ThinkerTab>('Concept'),[advanced,setAdvanced]=useState(false)
 useEffect(()=>{if(requestedStage)chooseStage(requestedStage.stage)},[requestedStage?.serial])
 useEffect(()=>{onStageChange?.(stage)},[stage])
 const [search,setSearch]=useState(''),[assetFilter,setAssetFilter]=useState('')
 const [state,setState]=useState<Phase1State|null>(null),[brief,setBrief]=useState<Phase1Brief>(freshBrief)
 const [projectId,setProjectId]=useState(''),[prompt,setPrompt]=useState(''),[concept,setConcept]=useState<ThinkerOutput|null>(null),[parentId,setParentId]=useState('')
 const [thinkerOutput,setThinkerOutput]=useState<StrictThinkerOutput|null>(null)
 const [imageAction,setImageAction]=useState<'generate'|'regenerate'|'variation'>('generate')
 const [conceptBrief,setConceptBrief]=useState(''),[busy,setBusy]=useState(''),[error,setError]=useState(''),[preview,setPreview]=useState<Asset|null>(null),[notice,setNotice]=useState(''),[saveStatus,setSaveStatus]=useState('')
 const projectRef=useRef(''),briefRef=useRef(brief),busyRef=useRef(false),creation=useRef<Promise<string>|null>(null)
 const savedBrief=useRef(''),savedPrompt=useRef(''),requestId=useRef<string|null>(null),requestFingerprint=useRef('')
 const workspaceVersion=useRef(0)
 const hydrated=useRef(false),handledThinker=useRef(''),pendingThinker=useRef('')
 const promptRef=useRef<HTMLTextAreaElement>(null),briefRefElement=useRef<HTMLTextAreaElement>(null)
 const saveQueue=useRef<Promise<unknown>>(Promise.resolve())
 briefRef.current=brief
 function selectId(id:string){projectRef.current=id;setProjectId(id)}
 function applyProject(project:Phase1Project,generations:Phase1Generation[]){
  const nextBrief=normalizePhase1Brief(project.brief)
  selectId(project.id);setBrief(nextBrief);savedBrief.current=JSON.stringify(nextBrief)
  const thinker=generations.find(j=>j.id===project.latestThinkerId)||generations.filter(j=>j.projectId===project.id&&j.type==='thinker'&&j.status==='ready').sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0]
  if(thinker?.concept){setStage('Visuals');setTab('Visual Direction');setThinkerOutput(thinker.thinkerOutput||null);setConcept(thinker.concept);setPrompt(project.editablePrompt ?? thinker.prompt ?? thinker.concept.image_prompt);setParentId(project.promptSourceId||thinker.id);handledThinker.current=thinker.id;setConceptBrief(directionKey(normalizePhase1Brief(thinker.brief)));savedPrompt.current=project.editablePrompt??thinker.prompt}
  else {setThinkerOutput(null);setConcept(null);setPrompt('');setParentId('');setConceptBrief('')}
  pendingThinker.current=generations.find(j=>j.projectId===project.id&&j.type==='thinker'&&active(j))?.id||''
 }
 async function load(){
  const s=await phase1Request<Phase1State>('/api/phase1');setState(s)
  if(!hydrated.current){
   hydrated.current=true
   const selected=s.projects.find(p=>p.id===data.session.projectId)||s.projects[0]
   if(selected)applyProject(selected,s.generations)
  }
  const thinker=s.generations.find(j=>j.id===pendingThinker.current)
  if(thinker?.status==='ready'&&thinker.concept&&handledThinker.current!==thinker.id&&thinker.projectId===projectRef.current){
   handledThinker.current=thinker.id;pendingThinker.current='';setStage('Visuals');setTab('Visual Direction');setAdvanced(false);setError('');setImageAction('generate');setSaveStatus('Brief saved');setThinkerOutput(thinker.thinkerOutput||null);setConcept(thinker.concept);setPrompt(thinker.prompt||thinker.concept.image_prompt);savedPrompt.current=thinker.prompt;setParentId(thinker.id);setConceptBrief(directionKey(normalizePhase1Brief(thinker.brief)));setNotice(thinker.thinkerOutput?'Your direction is ready. Choose Generate Image to create your visual.':'Your concept and image prompt are ready. Review or edit the prompt, then generate your image.')
  }else if(thinker&&['failed','needs_review'].includes(thinker.status)){pendingThinker.current='';setError(thinker.error||'Creative direction could not be completed. Review your brief and retry.')}
  return s
 }
 useEffect(()=>{void load().catch(e=>setError(e.message))},[])
 const currentJobs=state?.generations.filter(j=>j.projectId===projectId)||[]
 const working=currentJobs.some(active),thinking=currentJobs.some(j=>active(j)&&j.type==='thinker'),generating=currentJobs.some(j=>active(j)&&j.type==='image')
 const locked=!!busy||working
 useEffect(()=>{if(!working)return;const timer=setInterval(()=>void load().then(()=>refresh()).catch(e=>setError(e.message)),3000);return()=>clearInterval(timer)},[working,projectId])
 useEffect(()=>{if(!notice)return;const t=setTimeout(()=>setNotice(''),6500);return()=>clearTimeout(t)},[notice])
 useEffect(()=>{if(!preview)return;const close=(e:KeyboardEvent)=>{if(e.key==='Escape')setPreview(null)};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close)},[preview])
 async function act(label:string,fn:()=>Promise<void>){
  if(busyRef.current)return
  busyRef.current=true;setBusy(label);setError('')
  try{await fn()}catch(e){setError((e as Error).message)}finally{busyRef.current=false;setBusy('')}
 }
 async function ensureProject(value:Phase1Brief=briefRef.current){
  if(projectRef.current)return projectRef.current
  if(creation.current)return creation.current
  const version=workspaceVersion.current
  creation.current=phase1Request<Phase1Project>('/api/phase1/projects',{brief:value}).then(async p=>{
   if(version!==workspaceVersion.current)return p.id
   selectId(p.id);savedBrief.current=JSON.stringify(value);setState(s=>s?{...s,projects:[...s.projects.filter(v=>v.id!==p.id),p]}:s)
   await api.invoke('session.update',{projectId:p.id});await refresh();return p.id
  }).finally(()=>{creation.current=null})
  return creation.current
 }
 async function persistBrief(value:Phase1Brief){
  const serialized=JSON.stringify(value),targetId=projectRef.current,version=workspaceVersion.current
  saveQueue.current=saveQueue.current.catch(()=>{}).then(async()=>{
   if(version!==workspaceVersion.current)return
   const id=targetId||await ensureProject(value)
   if(version!==workspaceVersion.current)return
   if(savedBrief.current===serialized)return
   const p=await phase1Request<Phase1Project>('/api/phase1/projects',{projectId:id,brief:value})
   if(version!==workspaceVersion.current)return
   savedBrief.current=serialized;setState(s=>s?{...s,projects:[...s.projects.filter(v=>v.id!==p.id),p]}:s)
  })
  await saveQueue.current
 }
 useEffect(()=>{
  if(!hydrated.current||locked||!(brief.creativeRequest.trim()||brief.productName.trim()||brief.productDescription.trim()||brief.productIds.length||brief.referenceIds.length))return
  const timer=setTimeout(()=>{setSaveStatus('Saving brief…');void persistBrief(brief).then(()=>setSaveStatus('Brief saved')).catch(e=>{setSaveStatus('Brief not saved');setError(e.message)})},800)
  return()=>clearTimeout(timer)
 },[brief,locked])
 useEffect(()=>{
  if(!parentId||!concept||locked||prompt===savedPrompt.current)return
  const id=parentId,value=prompt
  const timer=setTimeout(()=>{setSaveStatus('Saving prompt…');void phase1Request<Phase1Generation>('/api/phase1/prompt',{generationId:id,prompt:value}).then(()=>{savedPrompt.current=value;setSaveStatus('Prompt saved')}).catch(e=>{setSaveStatus('Prompt not saved');setError(e.message)})},800)
  return()=>clearTimeout(timer)
 },[prompt,parentId,concept,locked])
 function patch(next:Partial<Phase1Brief>){setBrief(v=>({...v,...next}));requestId.current=null;setSaveStatus('Unsaved changes')}
 function token(value:unknown){const key=JSON.stringify(value);if(requestFingerprint.current!==key){requestId.current=null;requestFingerprint.current=key}return requestId.current??=crypto.randomUUID()}
 function upsert(job:Phase1Generation){setState(s=>s?{...s,generations:[...s.generations.filter(j=>j.id!==job.id),job]}:s)}
 async function think(action:'create'|'improve'|'regenerate',refinement?:string){
  await act('Submitting creative brief',async()=>{
   await persistBrief(brief);setSaveStatus('Brief saved')
   const payload={projectId:projectRef.current,brief,input:projectInputFromBrief(brief),action,...(action==='create'?{}:{prompt:refinement?prompt+'\nRefinement direction: '+refinement:prompt,parentId})}
   const job=await phase1Request<Phase1Generation>('/api/thinker',{...payload,requestId:token(payload)})
   requestId.current=null;pendingThinker.current=job.id;upsert(job);await load();await refresh()
  })
 }
 async function generate(action:'generate'|'regenerate'|'variation'='generate',source?:Phase1Generation){
  await act('Submitting image request',async()=>{
   const value=source?.brief||brief,id=source?.projectId||await ensureProject(value),finalPrompt=source?.prompt||prompt
   if(!finalPrompt.trim())throw Error('Review the image prompt before generating.')
   const payload={projectId:id,prompt:finalPrompt,format:value.format,productIds:value.productIds,referenceIds:value.referenceIds,parentId:source?.id||parentId,action}
   if(source){selectId(id);setBrief(normalizePhase1Brief(value));setPrompt(finalPrompt);setThinkerOutput(source.thinkerOutput||null);setConcept(source.concept);setParentId(source.id);setConceptBrief(directionKey(value));savedPrompt.current=finalPrompt;await api.invoke('session.update',{projectId:id})}
   const job=await phase1Request<Phase1Generation>('/api/images/generate',{...payload,requestId:token(payload)})
   requestId.current=null;setImageAction('generate');upsert(job);await refresh()
  })
 }
 async function upload(files:File[],kind:'reference'|'product'){
  await act('Uploading images',async()=>{
   if(brief.referenceIds.length+brief.productIds.length+files.length>5)throw Error('Use up to five product and reference images combined.')
   if(files.some(f=>!['image/png','image/jpeg','image/webp'].includes(f.type)))throw Error('Choose PNG, JPEG or WebP images.')
   const id=await ensureProject(),result=await uploadFiles(id,files,state?.maxUploadBytes)
   const key=kind==='reference'?'referenceIds':'productIds',next={...brief,[key]:[...brief[key],...result.assets.map(a=>a.id)]}
   setBrief(next);briefRef.current=next;await persistBrief(next);setSaveStatus('Brief saved');await refresh()
   if(result.errors.length)throw Error(result.errors.join(' '))
  })
 }
 function restore(j:Phase1Generation,variation=false){
  setStage('Visuals');setTab('Visual Direction');setAdvanced(true);setError('')
  workspaceVersion.current++;setImageAction(variation?'variation':'generate')
  selectId(j.projectId);setBrief(normalizePhase1Brief(j.brief));savedBrief.current=JSON.stringify(normalizePhase1Brief(j.brief));setPrompt(j.prompt);setThinkerOutput(j.thinkerOutput||null);setConcept(j.concept);setParentId(j.id);setConceptBrief(directionKey(normalizePhase1Brief(j.brief)));savedPrompt.current=j.prompt;requestId.current=null
  void api.invoke('session.update',{projectId:j.projectId}).catch(e=>setError(e.message))
  setNotice(variation?'Edit the prompt to describe your variation, then click Generate image.':'Prompt restored. Review it, then explicitly generate a new image.')
  requestAnimationFrame(()=>{promptRef.current?.focus();promptRef.current?.scrollIntoView({behavior:'smooth',block:'center'})})
 }
 function newCreation(){setStage('Brief');setTab('Concept');setAdvanced(false);onSection('Create');workspaceVersion.current++;setImageAction('generate');selectId('');setBrief(freshBrief());setPrompt('');setThinkerOutput(null);setConcept(null);setParentId('');setConceptBrief('');savedBrief.current='';savedPrompt.current='';requestId.current=null;pendingThinker.current='';setError('');setSaveStatus('');void api.invoke('session.update',{projectId:null}).catch(e=>setError(e.message));window.scrollTo({top:0,behavior:'smooth'});briefRefElement.current?.focus()}
 function changeProject(id:string){
  setStage('Brief');setTab('Concept');setAdvanced(false);
  workspaceVersion.current++;setImageAction('generate')
  const p=state?.projects.find(v=>v.id===id)
  if(p)applyProject(p,state!.generations)
  else{selectId(id);setBrief({...freshBrief(),productName:data.projects.find(v=>v.id===id)?.name||''});setThinkerOutput(null);setConcept(null);setPrompt('');setParentId('');setConceptBrief('');savedBrief.current=''}
  setError('');requestId.current=null;void api.invoke('session.update',{projectId:id||null}).catch(e=>setError(e.message))
 }
 const selected=IMAGE_FORMATS.find(f=>f.id===brief.format)!
 const assets=(ids:string[])=>ids.map(id=>data.assets.find(a=>a.id===id)).filter((a):a is Asset=>!!a)
 const ready=!!concept&&!!parentId&&conceptBrief===directionKey(brief)
 const available=!!state?.enabled&&!!state.configured
 const projectOptions=[...data.projects.map(p=>({id:p.id,name:p.name})),...(state?.projects||[]).filter(p=>!data.projects.some(v=>v.id===p.id)).map(p=>({id:p.id,name:p.name}))]

 const newest=[...currentJobs].sort((a,b)=>b.createdAt.localeCompare(a.createdAt))
 const latestImage=newest.find(j=>j.type==='image'&&j.status==='ready'&&data.assets.some(a=>a.id===j.assetId))||null
 const latestAsset=data.assets.find(a=>a.id===latestImage?.assetId)||null
 const latestJob=newest[0],shownError=error||(['failed','needs_review'].includes(latestJob?.status||'')?latestJob.error:'')||''
 const references=assets([...brief.productIds,...brief.referenceIds])
 const visibleAssets=data.assets.filter(a=>a.kind==='image'&&(!assetFilter||a.projectId===assetFilter)&&a.name.toLowerCase().includes(search.toLowerCase()))
 function chooseStage(value:StudioStage){setStage(value);if(value==='Visuals')setTab('Visual Direction');if(value==='Thinker')setTab('Concept');if(value==='Brief')briefRefElement.current?.focus();if(window.innerWidth<1080)requestAnimationFrame(()=>document.getElementById(value==='Brief'?'brief-area':value==='Export'?'export-area':'thinker-area')?.scrollIntoView({behavior:'smooth',block:'start'}))}
 function visualEdit(){setStage('Visuals');setTab('Visual Direction');setAdvanced(true);requestAnimationFrame(()=>promptRef.current?.focus())}
 function downloadAsset(asset:Asset){void act('Preparing download',async()=>{await api.invoke('asset.download',{id:asset.id})})}
 const previewDialog=preview&&<Modal title="Image preview" close={()=>setPreview(null)}><div className="asset-preview"><AssetImage asset={preview}/><button className="primary" disabled={!!busy} onClick={()=>downloadAsset(preview)}><ArrowDownToLine size={16}/>Download original</button></div></Modal>
 return <main className="pipeline-studio">
  {notice&&<div className="studio-toast" role="status"><Check size={17}/><span>{notice}</span><button aria-label="Dismiss studio notice" onClick={()=>setNotice('')}><X size={16}/></button></div>}
  {section==='Create'?<>
   <section className="studio-heading"><div><span className="eyebrow">Your creative advantage</span><h1>Create UGC<span className="heading-dot">.</span></h1><p>Turn a brief into ready-to-generate creative with Synapse.</p></div><div className="project-controls"><label className="sr-only" htmlFor="current-project">Current project</label><select id="current-project" value={projectId} disabled={locked} onChange={e=>e.target.value?changeProject(e.target.value):newCreation()}><option value="">Untitled creation</option>{projectOptions.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select><button className="new-creation" disabled={locked} onClick={newCreation}><Plus size={16}/>New creation</button></div></section>
   <StudioProgress stage={stage} hasDirection={ready} hasImage={!!latestAsset} onStage={chooseStage} onUnavailable={setNotice}/>
   {shownError&&<div className="studio-error" role="alert"><div><strong>Let’s get your creative moving.</strong><p>{customerError(shownError)}</p></div><button disabled={!!busy} onClick={()=>void act('Checking status',async()=>{await load();await refresh()})}><RefreshCw size={15}/>Check status</button></div>}
   <div className="studio-workspace">
    <div id="brief-area"><CreativeBrief brief={brief} onChange={patch} locked={locked} thinking={thinking||busy==='Submitting creative brief'} available={available} saveStatus={saveStatus} ready={ready&&!!prompt.trim()} generating={generating||busy==='Submitting image request'} onThink={()=>void think('create')} onGenerate={()=>void generate(imageAction)} onUpload={(files,kind)=>void upload(files,kind)} assets={references} onPreview={setPreview} briefRef={briefRefElement}/></div>
    <div id={stage==='Export'?'export-area':'thinker-area'}>{(stage==='Voice'||stage==='Video')?<VoiceVideoStage key={projectId+'.'+stage} stage={stage} projectId={projectId} output={thinkerOutput} image={latestImage} onOpenVoice={()=>chooseStage('Voice')} scriptKey={projectId+'.'+(handledThinker.current||parentId)}/>:stage==='Export'&&latestImage&&latestAsset?<section className="studio-panel export-panel"><header className="panel-heading"><h2>Ready to take it places.</h2><ArrowDownToLine size={20}/></header><div className="panel-scroll"><span className="eyebrow">Your finished image</span><h3>One frame.<br/>So many possibilities.</h3><p>Download the original, or export a platform-ready PNG. Your composition stays intact.</p><div className="export-option"><div><strong>Original image</strong><p>{latestImage.width} × {latestImage.height} · generated resolution</p></div><button disabled={locked} onClick={()=>downloadAsset(latestAsset)}>Download original</button></div><div className="export-option"><div><strong>{IMAGE_FORMATS.find(f=>f.id===latestImage.brief.format)!.label}</strong><p>{IMAGE_FORMATS.find(f=>f.id===latestImage.brief.format)!.width} × {IMAGE_FORMATS.find(f=>f.id===latestImage.brief.format)!.height} · PNG export</p><small>Fits without stretching; padding only when needed.</small></div><button className="primary" disabled={locked} onClick={()=>void act('Exporting PNG',async()=>{await exportImage(asImageJob(latestImage))})}>Export PNG</button></div><div className="future-export"><LockKeyhole size={16}/><p>Download completed MP4s from the Video stage.</p></div></div></section>:<ThinkerWorkspace concept={concept} output={thinkerOutput} thinking={thinking||busy==='Submitting creative brief'} locked={locked} available={available} ready={ready} prompt={prompt} onPrompt={v=>{setPrompt(v);requestId.current=null}} promptRef={promptRef} tab={tab} onTab={v=>{setTab(v);setStage(v==='Visual Direction'?'Visuals':'Thinker')}} advanced={advanced} onAdvanced={setAdvanced} onThink={(action,refinement)=>void think(action,refinement)} onGenerate={()=>void generate(imageAction)} variation={imageAction==='variation'} scriptKey={projectId+'.'+(handledThinker.current||parentId)} onVisuals={()=>{setStage('Visuals');setTab('Visual Direction')}}/>}</div>
    <CreativePreview asset={latestAsset} job={latestImage} ratio={latestImage?IMAGE_FORMATS.find(f=>f.id===latestImage.brief.format)!.ratio:selected.ratio} concept={concept} generating={generating||busy==='Submitting image request'} locked={locked} available={available} onPreview={()=>setPreview(latestAsset)} onEdit={()=>{if(latestImage)restore(latestImage);visualEdit()}} onRegenerate={()=>latestImage&&void generate('regenerate',latestImage)} onDownload={()=>latestAsset&&downloadAsset(latestAsset)} onVariation={()=>{if(latestImage)restore(latestImage,true);visualEdit()}}/>
   </div>
   <div className="workspace-footnote"><span><LockKeyhole size={12}/>Your project and media stay private.</span><button className="text-action" disabled={!!busy} onClick={()=>void act('Refreshing studio',async()=>{await load();await refresh()})}><RefreshCw size={13}/>Refresh studio</button><span>Composer · Coming next</span></div>
  </>:section==='Projects'?<>
   <section className="library-heading"><div><span className="eyebrow">Ideas, becoming something</span><h1>Your projects<span className="heading-dot">.</span></h1><p>Pick up where you left off.</p></div><button className="primary" disabled={locked} onClick={()=>{newCreation();onSection('Create')}}><Plus size={18}/>New creation</button></section>
   {!projectOptions.length?<div className="library-empty"><Layers3 size={32}/><h2>Room for your next great idea.</h2><p>Create a brief to start your first project.</p><button className="primary" onClick={()=>onSection('Create')}>Create a project</button></div>:<div className="project-library">{projectOptions.map(p=>{const jobs=state?.generations.filter(j=>j.projectId===p.id)||[],image=jobs.find(j=>j.type==='image'&&j.status==='ready'),a=data.assets.find(a=>a.id===image?.assetId),count=jobs.filter(j=>j.type==='image'&&j.status==='ready').length;return <button className="project-tile" disabled={locked} key={p.id} onClick={()=>{changeProject(p.id);onSection('Create')}}><div className="project-cover">{a?<AssetImage asset={a}/>:<span><Layers3 size={32}/>A creative in the making</span>}</div><div><h2>{p.name}</h2><p>{count?count+' generated image'+(count===1?'':'s'):jobs.some(j=>j.status==='ready')?'Creative direction ready':'Brief saved'}<ArrowUpRight size={17}/></p></div></button>})}</div>}
  </>:section==='Assets'?<>
   <section className="library-heading"><div><span className="eyebrow">Your visual world</span><h1>Assets<span className="heading-dot">.</span></h1><p>Uploaded references and generated frames, all in one place.</p></div><div className="asset-filter"><label className="sr-only" htmlFor="asset-search">Search assets</label><input id="asset-search" placeholder="Search assets" value={search} onChange={e=>setSearch(e.target.value)}/><label className="sr-only" htmlFor="asset-project">Filter by project</label><select id="asset-project" value={assetFilter} onChange={e=>setAssetFilter(e.target.value)}><option value="">All projects</option>{projectOptions.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></div></section>
   {!visibleAssets.length?<div className="library-empty"><ImagePlus size={32}/><h2>{search||assetFilter?'No images match your search.':'Your visual library starts here.'}</h2><p>{search||assetFilter?'Try another name or project.':'Upload product photos and references from your creative brief.'}</p><button onClick={()=>{setSearch('');setAssetFilter('');if(!data.assets.length)onSection('Create')}}>{search||assetFilter?'Clear filters':'Back to Create'}</button></div>:<div className="asset-library">{visibleAssets.map(a=>{const j=state?.generations.find(j=>j.assetId===a.id),old=data.outputs.find(o=>o.assetId===a.id);return <article className="asset-tile" key={a.id}><button className="asset-cover" aria-label={'Preview '+a.name} onClick={()=>setPreview(a)}><AssetImage asset={a}/></button><div><span className="eyebrow">{j?'Generated image':old?'Saved image':'Uploaded reference'}</span><h2>{a.name}</h2>{j&&<small>Generated {j.width} × {j.height}</small>}<div className="asset-actions"><button disabled={!!busy} onClick={()=>downloadAsset(a)}><ArrowDownToLine size={14}/>Download</button>{j&&<button disabled={locked} onClick={()=>{restore(j);onSection('Create');visualEdit()}}><Pencil size={14}/>Edit Direction</button>}</div></div></article>})}</div>}
  </>:<section className="brand-coming"><span className="brand-coming-icon"><Layers3 size={35}/></span><span className="quiet-badge"><LockKeyhole size={12}/>Coming soon</span><h1>A home for<br/>your brand.</h1><p>Keep your visual identity close to every creation. Brand Kit is planned for a future release.</p><p className="quiet-note">For now, add product details and reference images to your brief to guide each project.</p><button className="primary" onClick={()=>onSection('Create')}>Back to Create <ArrowRight size={17}/></button></section>}
  {previewDialog}
 </main>
}

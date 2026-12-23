import { useEffect, useState, type CSSProperties, type RefObject } from 'react'
import { ArrowDownToLine, ArrowRight, Check, CheckCheck, ChevronDown, Clock3, Image, LockKeyhole, Pencil, RefreshCw, Sparkles, WandSparkles, ZoomIn } from 'lucide-react'
import type { Asset } from '../../shared/types'
import type { Phase1Generation, ThinkerOutput } from '../../shared/phase1'
import type { ThinkerOutput as CreativeDirection } from '../../domain/thinker/thinker.types'
import { countScriptWords, getScriptWordRange } from '../../domain/thinker/thinker.utils'
import { AssetImage } from './components'
import { DEFAULT_MOTION_DIRECTION_PROMPT, DEFAULT_MOTION_NEGATIVE_PROMPT, LEGACY_DEFAULT_MOTION_DIRECTION_PROMPT, LEGACY_DEFAULT_MOTION_NEGATIVE_PROMPT } from '../../shared/phase2'

export type StudioSection='Create'|'Projects'|'Assets'|'Brand Kit'
export type StudioStage='Brief'|'Thinker'|'Visuals'|'Voice'|'Video'|'Export'
export type ThinkerTab='Concept'|'Script'|'Visual Direction'
export const languageNames={en:'English',fr:'French','ar-MA':'Moroccan Darija',ar:'Arabic'}
export function customerError(message:string){
 if(/quota|billing|budget|rate limit/i.test(message))return 'Generation is temporarily unavailable because the workspace has reached its generation limit. Ask the workspace owner to check the connected account balance or try again later.'
 // Provider key expiry is not browser-session expiry. Keep its recovery action specific.
 if(/OpenAI/i.test(message)&&/API[ _-]?key|credential|secret/i.test(message)&&/expired|invalid|rejected/i.test(message))return 'OpenAI rejected the saved API key'+(/expired/i.test(message)?' because it has expired':'')+'. Update OPENAI_API_KEY in Cloudflare → Workers & Pages → synapse-ai → Settings → Variables and Secrets, then save and deploy. Your brief and images are still saved.'
 if(/could not reach Cloudflare Access/i.test(message))return message
 if(/Cloudflare Access|private session|sign[ -]in (?:again|through|to)|sign in, then/i.test(message))return 'Your private session needs a new sign-in. Reload Synapse and sign in again; your saved work is safe.'
 if(/configuration|configured|secret|model|credential|disabled|not connected/i.test(message))return 'Generation needs attention from your workspace owner. Your brief and uploaded images are still saved.'
 if(/confirm|interrupted|history|provider ID|redirect/i.test(message))return 'We could not confirm this generation. Check its status before trying again to avoid a duplicate request.'
 if(/network|connection|fetch|connect|unavailable/i.test(message))return 'The connection was interrupted. Check your connection and refresh the status; your saved work is safe.'
 if(/limit|PNG|JPEG|WebP|five|5 MB|active request|prompt|brief|image|product|project/i.test(message)&&!/OpenAI|GPT|API|JSON|TypeError|Error:|schema/i.test(message))return message
 return 'This request could not be completed. Review your brief and check the status before retrying.'
}
export function StudioProgress({stage,hasDirection,hasImage,onStage,onUnavailable}:{stage:StudioStage;hasDirection:boolean;hasImage:boolean;onStage:(s:StudioStage)=>void;onUnavailable:(message:string)=>void}){
 return <nav className="studio-progress" aria-label="Creation progress">{['Brief','Thinker','Visuals','Voice','Video','Compose','Export'].map((name,i)=>{
  const future=name==='Compose',disabled=future||(name==='Export'&&!hasImage)
  const done=(name==='Brief'&&hasDirection)||(name==='Thinker'&&hasDirection)||(name==='Visuals'&&hasImage)
  return <button key={name} aria-current={name===stage?'step':undefined} aria-disabled={disabled||undefined} title={future?'Coming next':disabled?'Generate an image to export':undefined} onClick={()=>disabled?onUnavailable(future?name+' · Coming next.':'Generate an image to unlock image export. Video export is coming in Étape 2.'):onStage(name as StudioStage)}>
   <span className={'step-number'+(done?' complete':'')}>{done?<Check size={13}/>:i+1}</span><span>{name}</span>{disabled&&<LockKeyhole size={12}/>}
  </button>
 })}</nav>
}
export function ThinkerWorkspace({concept,output,thinking,locked,available,ready,prompt,onPrompt,promptRef,tab,onTab,advanced,onAdvanced,onThink,onGenerate,variation,scriptKey,onVisuals}:{concept:ThinkerOutput|null;output:CreativeDirection|null;thinking:boolean;locked:boolean;available:boolean;ready:boolean;prompt:string;onPrompt:(v:string)=>void;promptRef:RefObject<HTMLTextAreaElement|null>;tab:ThinkerTab;onTab:(v:ThinkerTab)=>void;advanced:boolean;onAdvanced:(v:boolean)=>void;onThink:(action:'improve'|'regenerate',direction?:string)=>void;onGenerate:()=>void;variation:boolean;scriptKey:string;onVisuals:()=>void}){
 const [refine,setRefine]=useState(false),[refinement,setRefinement]=useState('')
 const c=output?.creative_direction
 return <section className="studio-panel thinker-panel" aria-label="Thinker workspace">
  <header className="panel-heading"><div className="panel-name"><span className="director-icon"><Sparkles size={19}/></span><h2>Thinker</h2></div><span className="quiet-badge">AI Creative Director</span></header>
  <div className="thinker-tabs" role="tablist" aria-label="Creative direction views">{(['Concept','Script','Visual Direction'] as const).map(name=><button key={name} id={'tab-'+name.replaceAll(' ','-')} role="tab" aria-selected={tab===name} aria-controls="thinker-content" onClick={()=>onTab(name)}>{name}</button>)}</div>
  <div className="panel-scroll thinker-content" id="thinker-content" role="tabpanel" aria-labelledby={'tab-'+tab.replaceAll(' ','-')}>
   {thinking?<div className="thinking-state" role="status"><div className="thinking-mark"><Sparkles size={29}/></div><span className="eyebrow">A little thinking. A stronger idea.</span><h3>Synapse is building your creative direction…</h3><p>Finding the hook, shaping the story and designing a look around your brief.</p><div className="thinking-lines"><span/><span/><span/></div><div className="thinking-tags"><span>Concept</span><span>Script</span><span>Visual direction</span></div></div>:
   !concept?<div className="thinker-empty"><span className="eyebrow">Your idea, with intention</span><h3>A great creative starts<br/>with a clear direction.</h3><p>Tell us what you have in mind. Synapse will turn your brief into a concept, a spoken script and a visual direction you can make your own.</p><div className="empty-editorial"><span>01</span><div><h4>A concept worth creating</h4><p>A purposeful hook and a believable creator moment.</p></div></div><div className="empty-editorial"><span>02</span><div><h4>A voice for your story</h4><p>A natural script, written for your audience.</p></div></div><div className="empty-editorial"><span>03</span><div><h4>A look that feels like you</h4><p>Presenter, setting, framing and light, considered together.</p></div></div></div>:
   <><div className="direction-status"><CheckCheck size={15}/><span>Thinker generated ✓</span>{!ready&&<span className="changed-badge">Brief changed</span>}</div>
    {!ready&&<p className="inline-note">Your brief has changed. Generate a new creative direction before creating the image.</p>}
    {tab==='Concept'&&<div className="concept-editorial">
     <span className="eyebrow">The big idea</span><h3>{concept.concept.title}</h3>
     <p className="concept-lead">{c?.concept||concept.concept.direction}</p>
     {c?.hook&&<blockquote><span>Opening hook</span>{c.hook}</blockquote>}
     <dl className="direction-details">{(c?[['Presenter',c.presenter_direction],['Environment',c.environment_direction],['Camera',c.camera_direction],['Lighting',c.lighting_direction]]:[['Visual style',concept.concept.visual_style],['Composition',concept.concept.composition],['Camera',concept.concept.camera],['Lighting',concept.concept.lighting]]).map(([title,value])=><div key={title}><dt>{title}</dt><dd>{value}</dd></div>)}</dl>
     <div className="editorial-next"><p>The idea is ready. Give it a look.</p><button className="text-action" onClick={onVisuals}>Explore visual direction <ArrowRight size={16}/></button></div>
    </div>}
    {tab==='Script'&&(output?<ScriptEditor key={scriptKey} storageKey={scriptKey} output={output} disabled={locked}/>:<div className="content-empty"><h3>A script for your story.</h3><p>This saved direction predates scripts. Regenerate the direction to create a script and motion plan.</p></div>)}
    {tab==='Visual Direction'&&<div className="visual-direction">
     <span className="eyebrow">Your visual direction</span><h3>Ready for its first frame.</h3><p className="concept-lead">{c?.visual_style||concept.concept.visual_style}</p>
     <details className="direction-summary"><summary>Composition & styling <ChevronDown size={15}/></summary><dl className="direction-details"><div><dt>Subject & setting</dt><dd>{c?.presenter_direction||concept.concept.direction} {c?.environment_direction}</dd></div><div><dt>Framing & light</dt><dd>{c?.camera_direction||concept.concept.camera} {c?.lighting_direction||concept.concept.lighting}</dd></div></dl></details>
     {!!concept.product_requirements.length&&<div className="preserve-note"><Check size={16}/><p>{concept.product_requirements.join(' ')}</p></div>}
     <details className="advanced-prompt" open={advanced} onToggle={e=>onAdvanced(e.currentTarget.open)}><summary><span><Pencil size={15}/>Advanced Prompt</span><ChevronDown size={16}/></summary><p>Fine-tune exactly what goes into your image. Changes are saved with this project.</p><label htmlFor="image-prompt">Image prompt</label><textarea id="image-prompt" ref={promptRef} value={prompt} rows={10} maxLength={20000} disabled={locked} onChange={e=>onPrompt(e.target.value)}/></details>
     {variation&&<p className="inline-note">Creating a variation. Describe the changes in Advanced Prompt, then generate.</p>}
     <p className="quiet-note">Your image is created only when you choose Generate Image.</p>
    </div>}
   </>}
  </div>
  {concept&&!thinking&&<footer className="thinker-footer">
   {refine&&<div className="refine-editor"><label htmlFor="refinement">What would you like to change?</label><textarea autoFocus id="refinement" rows={2} maxLength={1000} value={refinement} disabled={locked} onChange={e=>setRefinement(e.target.value)} placeholder="Make the setting more everyday. Keep the product close to the camera."/><div><button disabled={locked} onClick={()=>setRefine(false)}>Cancel</button><button className="primary" disabled={locked||!available||!refinement.trim()} onClick={()=>{onThink('improve',refinement);setRefine(false);setRefinement('')}}>Apply refinement</button></div></div>}
   <div className="thinker-actions">{tab==='Visual Direction'?<button className="primary" disabled={locked||!available||!ready||!prompt.trim()} onClick={onGenerate}><WandSparkles size={17}/>Generate Image<ArrowRight size={17}/></button>:<button className="secondary" disabled={locked||!available} onClick={()=>setRefine(!refine)}><Sparkles size={16}/>Refine</button>}<button className="text-action" disabled={locked||!available} onClick={()=>onThink('regenerate')}><RefreshCw size={15}/>Rethink</button>{tab==='Visual Direction'&&<button className="text-action" disabled={locked||!available} onClick={()=>setRefine(!refine)}>Refine</button>}</div>
  </footer>}
 </section>
}
function ScriptEditor({storageKey,output,disabled}:{storageKey:string;output:CreativeDirection;disabled:boolean}){
 const original=output.audio_track.video_script,key='synapse.script-draft.'+storageKey
 const motionKey='synapse.motion-direction-v2.'+storageKey
 const [script,setScript]=useState(original),[status,setStatus]=useState('Editable script · not voiced yet')
 const [motionPrompt,setMotionPrompt]=useState(DEFAULT_MOTION_DIRECTION_PROMPT),[negativePrompt,setNegativePrompt]=useState(DEFAULT_MOTION_NEGATIVE_PROMPT)
 useEffect(()=>{try{const stored=localStorage.getItem(key);if(stored!==null){setScript(stored);setStatus('Draft saved in this browser')}}catch{setStatus('Browser storage unavailable. Copy your script before leaving.')}},[key])
 useEffect(()=>{try{const stored=JSON.parse(localStorage.getItem(motionKey)||'null');const savedPrompt=typeof stored?.prompt==='string'?stored.prompt:null;const savedNegative=typeof stored?.negativePrompt==='string'?stored.negativePrompt:null;setMotionPrompt(!savedPrompt||savedPrompt===LEGACY_DEFAULT_MOTION_DIRECTION_PROMPT?DEFAULT_MOTION_DIRECTION_PROMPT:savedPrompt);setNegativePrompt(!savedNegative||savedNegative===LEGACY_DEFAULT_MOTION_NEGATIVE_PROMPT?DEFAULT_MOTION_NEGATIVE_PROMPT:savedNegative)}catch{setMotionPrompt(DEFAULT_MOTION_DIRECTION_PROMPT);setNegativePrompt(DEFAULT_MOTION_NEGATIVE_PROMPT)}},[motionKey])
 function edit(value:string){setScript(value);try{localStorage.setItem(key,value);setStatus('Draft saved in this browser')}catch{setStatus('Not saved. Copy your script before leaving.')}}
 function editMotion(prompt:string,nextNegative=negativePrompt){setMotionPrompt(prompt);setNegativePrompt(nextNegative);try{localStorage.setItem(motionKey,JSON.stringify({prompt,negativePrompt:nextNegative}))}catch{}}
 const count=countScriptWords(script),range=getScriptWordRange(output.audio_track.language,output.audio_track.target_duration_seconds)
 return <div className="script-editor"><span className="eyebrow">Written to sound like you</span><h3>Your story, spoken naturally.</h3><div className="script-meta"><span>{languageNames[output.audio_track.language]}</span><span><Clock3 size={13}/>{output.audio_track.target_duration_seconds}s target</span><span>{count} words</span></div><label className="sr-only" htmlFor="video-script">Video Script</label><textarea id="video-script" dir="auto" rows={7} maxLength={1000} disabled={disabled} value={script} onChange={e=>edit(e.target.value)}/><div className="script-save"><small role="status">{status}</small>{script!==original&&<button className="text-action" disabled={disabled} onClick={()=>edit(original)}>Reset script</button>}</div>{(count<range.minWords||count>range.maxWords)&&<p className="inline-note">Aim for {range.minWords}–{range.maxWords} words for this duration. Your draft currently has {count}.</p>}<section className="motion-direction"><span className="eyebrow">For the moving image</span><h4>Motion Direction</h4><label htmlFor="thinker-motion-prompt">Prompt</label><textarea id="thinker-motion-prompt" rows={5} maxLength={800} disabled={disabled} value={motionPrompt} onChange={e=>editMotion(e.target.value)}/><label htmlFor="thinker-motion-negative">Negative prompt</label><textarea id="thinker-motion-negative" rows={3} maxLength={1200} disabled={disabled} value={negativePrompt} onChange={e=>editMotion(motionPrompt,e.target.value)}/><small role="status">Motion direction is editable and shared with the Video stage.</small></section></div>
}
export function CreativePreview({asset,job,ratio,concept,generating,locked,onPreview,onEdit,onRegenerate,onDownload,onVariation,available}:{asset:Asset|null;job:Phase1Generation|null;ratio:string;concept:ThinkerOutput|null;generating:boolean;locked:boolean;onPreview:()=>void;onEdit:()=>void;onRegenerate:()=>void;onDownload:()=>void;onVariation:()=>void;available:boolean}){
 const [w,h]=ratio.split(':').map(Number)
 return <aside className="studio-panel preview-panel" aria-label="Live preview"><header className="panel-heading"><h2>Live preview</h2><span className="quiet-badge">{ratio}</span></header>
  <div className="preview-stage">
   <div className={'preview-frame'+(asset?' has-image':'')} style={{'--frame-ratio':w/h,'--frame-width':(w/h*100)+'cqh'} as CSSProperties}>
    {asset?<button aria-label="Enlarge generated image" onClick={onPreview}><AssetImage asset={asset}/><span className="enlarge-mark"><ZoomIn size={17}/></span></button>:<div className="preview-placeholder"><span className="preview-icon">{generating?<Sparkles size={25}/>:<Image size={25}/>}</span><h3>{generating?'Creating your image…':concept?'Creative direction ready':'Your creative will appear here.'}</h3><p>{generating?'Turning your approved direction into a frame.':concept?'Your prompt is ready. Choose Generate Image to bring it to life.':'Start with your brief. Make it yours.'}</p></div>}
   </div>
   {generating&&asset&&<div className="preview-working" role="status"><Sparkles size={16}/>Creating your next image…</div>}
  </div>
  <div className="preview-caption"><span className="status-dot"/><span>{generating?'Image in progress':asset?'Your generated reference frame':concept?'Ready for your first frame':'A little space for something great.'}</span></div>
  {asset&&job?<footer className="preview-actions"><p>Generated {job.width} × {job.height}<br/><span>Original resolution · saved privately</span></p><div><button className="primary" disabled={locked} onClick={onDownload}><ArrowDownToLine size={16}/>Download</button><button aria-label="Edit image direction" disabled={locked} onClick={onEdit}><Pencil size={16}/>Edit</button></div><div><button className="text-action" disabled={locked||!available} onClick={onRegenerate}><RefreshCw size={14}/>Regenerate</button><button className="text-action" disabled={locked} onClick={onVariation}><Sparkles size={14}/>Create variation</button></div></footer>:<footer className="preview-empty-footer"><span>{concept?'Next up':'Made for real life'}</span><p>{concept?'Review Visual Direction, then generate your image.':'Natural stories. Thoughtful creative.'}</p></footer>}
 </aside>
}

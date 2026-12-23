import {
 isKlingNativeLanguage, klingNativeLanguages, klingSpeechFunding, klingRecordingFunding, klingEstimate, klingVideoMethod,
 KLING_NATIVE_MODEL, KLING_NATIVE_SCRIPT_LIMIT, KLING_NATIVE_MAX_SECONDS,
 type KlingPackReadiness, 
} from '../../shared/kling-model'
import { videoEligibility, KLING_MIN_VIDEO_SECONDS, KLING_MAX_VIDEO_SECONDS } from '../../shared/video-eligibility'
import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, RefreshCw } from 'lucide-react'
import { DEFAULT_MOTION_DIRECTION_PROMPT, DEFAULT_MOTION_NEGATIVE_PROMPT, LEGACY_DEFAULT_MOTION_DIRECTION_PROMPT, LEGACY_DEFAULT_MOTION_NEGATIVE_PROMPT, isRecoverableVideoFinish, isElevenLabsVoice, type Phase2State, type VoiceGeneration, type VoiceProviderName, type VideoJob } from '../../shared/phase2'
import type { Phase1Generation } from '../../shared/phase1'
import type { ThinkerOutput } from '../../domain/thinker/thinker.types'
import { phase1Request } from './api'

type StudioVideoRoute = 'kling_native'|'kling_lipsync'
const active = (status: string) => !['completed', 'failed'].includes(status)
const videoStages: Record<string, string> = {
 queued: 'Preparing video',
 generating_motion: 'Generating motion',
 motion_ready: 'Syncing voice',
 lip_syncing: 'Syncing voice',
 saving_video: 'Saving video',
 completed: 'Video ready',
 failed: 'Video needs attention'
}
const videoSteps = ['queued', 'generating_motion', 'lip_syncing', 'saving_video', 'completed']

export default function VoiceVideoStage({ stage, projectId, output, image, scriptKey, onOpenVoice }: {
 stage: 'Voice' | 'Video'; projectId: string; output: ThinkerOutput | null
 image: Phase1Generation | null; scriptKey: string
 onOpenVoice?:()=>void
}) {
 const [data, setData] = useState<Phase2State | null>(null)
 const [error, setError] = useState(''), [busy, setBusy] = useState(false), [approved, setApproved] = useState(false)
 const [voiceProvider, setVoiceProvider] = useState<VoiceProviderName>('elevenlabs')
 const [script, setScript] = useState(''), [voiceId, setVoiceId] = useState(''), [customVoice, setCustomVoice] = useState(false)
 const [route,setSelectedRoute]=useState<StudioVideoRoute>('kling_native')
 const [savedRecordingId,setSavedRecordingId]=useState('')
 const methodAccess=data?.speechMethods
 const native=route==='kling_native',usesRecording=route==='kling_lipsync'
 const method=klingVideoMethod(route)
 const [speechApproval,setSpeechApproval]=useState('')
 const [creditReport,setCreditReport]=useState<KlingPackReadiness|null>(null)
 const [creditRefresh,setCreditRefresh]=useState(0)
 const [manualVideoDuration,setManualVideoDuration]=useState<number|null>(null)
 const [motionPrompt,setMotionPrompt]=useState(DEFAULT_MOTION_DIRECTION_PROMPT),[negativePrompt,setNegativePrompt]=useState(DEFAULT_MOTION_NEGATIVE_PROMPT),[motionDraftReady,setMotionDraftReady]=useState(false)
 const [audioError, setAudioError] = useState(''), [videoError, setVideoError] = useState('')
 const scriptEdited = useRef(false), submitting = useRef(false), alive = useRef(true)
 const contentRef = useRef<HTMLDivElement>(null)
 const key = 'synapse.script-draft.' + scriptKey
 const videoDurationKey='synapse.video-duration.'+projectId
 const videoMethodKey='synapse.video-method-v2.'+projectId
 const motionDraftKey = 'synapse.motion-direction-v2.' + scriptKey
 const voice = data?.voices.find(v => v.mock === data.mock)
 const video = data?.videos.find(v => v.mock === data.mock)
 const previousVideoMethod=video?klingVideoMethod(video.route||'legacy_lipsync',video.motionModel):null
 const previousAttemptDifferentMethod=!!video&&(video.route||'legacy_lipsync')!==route
 const voiceBusy = !!voice && active(voice.status), videoBusy = !!video && active(video.status)

 useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
 async function load() {
  const result = await phase1Request<Phase2State>('/api/phase2?projectId=' + encodeURIComponent(projectId))
  if (alive.current) setData(result)
  return result
 }
 useEffect(() => {
  setData(null); setError(''); setApproved(false); setVoiceId(''); setCustomVoice(false); setVoiceProvider('elevenlabs'); setSelectedRoute('kling_native'); setSavedRecordingId('');setManualVideoDuration(null);setSpeechApproval('')
  if(stage==='Video')try {
   const previousMethodKey='synapse.video-method-v1.'+projectId
   const savedMethod=localStorage.getItem(videoMethodKey)
   if(savedMethod==='kling_lipsync'||savedMethod==='kling_native')setSelectedRoute(savedMethod)
   else if(savedMethod){localStorage.removeItem(videoMethodKey);localStorage.removeItem(videoDurationKey)}
   if(localStorage.getItem(previousMethodKey)){
    localStorage.removeItem(previousMethodKey)
    if(!savedMethod)localStorage.removeItem(videoDurationKey)
   }
   const savedDuration=Number(localStorage.getItem(videoDurationKey))
   if(Number.isInteger(savedDuration)&&savedDuration>=KLING_MIN_VIDEO_SECONDS&&savedDuration<=KLING_NATIVE_MAX_SECONDS)setManualVideoDuration(savedDuration)
  } catch {}
  scriptEdited.current = false
  let saved: string | null = null
  try { saved = localStorage.getItem(key) } catch {}
  setScript(saved ?? output?.audio_track.video_script ?? '')
  if (projectId) void load().then(result => {
   const approvedVoice = result.voices.find(v => v.mock === result.mock)
   if (stage==='Voice' && alive.current && approvedVoice && output && saved === null && !scriptEdited.current &&
    approvedVoice.language === output.audio_track.language &&
    approvedVoice.targetDuration === output.audio_track.target_duration_seconds) setScript(approvedVoice.script)
  }).catch(e => setError(e.message))
 }, [projectId, key, stage])
 useEffect(()=>{
  setMotionDraftReady(false)
  try{
   const stored=JSON.parse(localStorage.getItem(motionDraftKey)||'null')
   const savedPrompt=typeof stored?.prompt==='string'?stored.prompt:null
   const savedNegative=typeof stored?.negativePrompt==='string'?stored.negativePrompt:null
   setMotionPrompt(!savedPrompt||savedPrompt===LEGACY_DEFAULT_MOTION_DIRECTION_PROMPT?DEFAULT_MOTION_DIRECTION_PROMPT:savedPrompt)
   setNegativePrompt(!savedNegative||savedNegative===LEGACY_DEFAULT_MOTION_NEGATIVE_PROMPT?DEFAULT_MOTION_NEGATIVE_PROMPT:savedNegative)
  }catch{setMotionPrompt(DEFAULT_MOTION_DIRECTION_PROMPT);setNegativePrompt(DEFAULT_MOTION_NEGATIVE_PROMPT)}
  setMotionDraftReady(true)
 },[motionDraftKey])
 useEffect(() => {
  const result = stage === 'Voice' ? voice : video
  if (result && ['completed', 'failed'].includes(result.status)) contentRef.current?.scrollTo({ top: 0 })
 }, [stage, voice?.id, voice?.status, video?.id, video?.status])

 const checkCredits=stage==='Video'&&!!data&&!data.mock&&
  methodAccess?.[route]?.status==='ready'&&data.videoConfigured&&(!native||isKlingNativeLanguage(data.projectLanguage))
 useEffect(()=>{
  setCreditReport(null)
  if(!checkCredits)return
  let current=true
  phase1Request<KlingPackReadiness>('/api/video/kling/readiness').then(report=>{
   if(current)setCreditReport(report)
  }).catch(e=>{
   if(current)setCreditReport({configured:true,mock:false,packages:[],error:(e as Error).message})
  })
  return ()=>{current=false}
 },[checkCredits,creditRefresh,projectId])
 useEffect(() => { setAudioError('') }, [voice?.id, voice?.audioKey])
 useEffect(() => { setVideoError('') }, [video?.id, video?.finalKey])
 useEffect(() => {
  if (!voiceBusy && !videoBusy) return
  let cancelled = false, running = false
  const timer = setInterval(async () => {
   if (running) return
   running = true
   try {
    if (voiceBusy) await phase1Request('/api/voiceover/status/' + voice!.id)
    if (videoBusy) await phase1Request('/api/video/status/' + video!.id)
    if (!cancelled) { await load(); setError('') }
   } catch (e) { if (!cancelled) setError((e as Error).message) }
   finally { running = false }
  }, 3000)
  return () => { cancelled = true; clearInterval(timer) }
 }, [voice?.id, voiceBusy, video?.id, videoBusy])
 function edit(value: string) {
  scriptEdited.current = true; setScript(value); setApproved(false);setSpeechApproval('')
  try { localStorage.setItem(key, value) } catch {}
 }
 function editMotion(prompt:string,nextNegative=negativePrompt){
  setMotionPrompt(prompt);setNegativePrompt(nextNegative)
  try{localStorage.setItem(motionDraftKey,JSON.stringify({prompt,negativePrompt:nextNegative}))}catch{}
 }
 function chooseVideoDuration(value:string){
  const duration=value==='match'?null:Number(value)
  setManualVideoDuration(duration);setSpeechApproval('')
  try{if(duration===null)localStorage.removeItem(videoDurationKey);else localStorage.setItem(videoDurationKey,String(duration))}catch{}
 }
 function chooseVideoMethod(value:StudioVideoRoute){
  setSelectedRoute(value);setManualVideoDuration(null);setError('');setSpeechApproval('')
  try{localStorage.setItem(videoMethodKey,value);localStorage.removeItem(videoDurationKey)}catch{}
 }
 async function submit(type: 'voice' | 'video', forceNew=false) {
  if (submitting.current || (type==='video'&&(videoDisabledReason||videoBusy))) return
  submitting.current = true; setBusy(true); setError('')
  const pendingKey = 'synapse.phase2.request.' + projectId + '.' + type
  const input = type === 'voice'
   ? { projectId, script, language: output?.audio_track.language, ...(voiceProvider === 'openai' ? { provider: voiceProvider } : customVoice && voiceId.trim() ? { voiceId: voiceId.trim() } : {}) }
   : {
    projectId, route, expectedEndpoint:method.endpoint, imageGenerationId:image?.id,
    duration:usesRecording?undefined:eligibility?.duration??targetDuration,
    motionPrompt:motionPrompt.trim(),
    ...(usesRecording?{lipSyncApproved:true,motionModel:KLING_NATIVE_MODEL}:{}),
    ...(native?{motionModel:KLING_NATIVE_MODEL,approvedScript:script,scriptApproved:true}:{
     voiceoverGenerationId:eligibility?.voiceId,
    }),
   }
  // An interrupted response keeps its key; a fresh paid task requires another deliberate click.
  const fingerprint = JSON.stringify(input)
  let requestId = crypto.randomUUID()
  try {
   const pending = JSON.parse(sessionStorage.getItem(pendingKey) || 'null')
   if (!forceNew && pending?.fingerprint === fingerprint) requestId = pending.requestId
   sessionStorage.setItem(pendingKey, JSON.stringify({ fingerprint, requestId }))
   const result = await phase1Request<VoiceGeneration | VideoJob>(
    type==='voice'?'/api/voiceover':'/api/video/generate',
    {...input,requestId,...(type==='video'&&canTryLipSyncOnce?{unverifiedLipSyncEstimate:estimate.total}:{})},
   )
   if (alive.current) setData(d => d ? {
    ...d, ...(type === 'voice'
     ? { voices: [result as VoiceGeneration, ...d.voices.filter(v => v.id !== result.id)] }
     : { videos: [result as VideoJob, ...d.videos.filter(v => v.id !== result.id)] })
   } : d)
   sessionStorage.removeItem(pendingKey)
   if(type==='video'&&native&&alive.current)setSpeechApproval('')
  } catch (e) { if (alive.current) setError((e as Error).message) }
  finally { submitting.current = false; if (alive.current) setBusy(false) }
 }

 async function finishSavedVideo() {
  if(submitting.current||!video||!isRecoverableVideoFinish(video))return
  submitting.current=true;setBusy(true);setError('')
  try {
   const result=await phase1Request<VideoJob>('/api/video/finish',{jobId:video.id})
   if(alive.current)setData(d=>d?{...d,videos:[result,...d.videos.filter(v=>v.id!==result.id)]}:d)
  }catch(e){if(alive.current)setError((e as Error).message)}
  finally{submitting.current=false;if(alive.current)setBusy(false)}
 }

 const audioUrl = voice && !voice.mock ? voice.audioUrl || (voice.audioKey ? '/api/voiceover/' + voice.id + '/audio' : null) : null
 const savedVideo = data?.videos.find(v => !v.mock && v.status === 'completed' && (v.finalUrl || v.finalKey))
 const finalUrl = !data?.mock && savedVideo ? savedVideo.finalUrl || '/api/video/' + savedVideo.id + '/final' : null
 const showingEarlierVideo = !!finalUrl && savedVideo?.id !== video?.id
 const voiceReady = voice?.status === 'completed' && (voice.mock ? data?.mock : !!audioUrl)
 const voiceTargetDuration=data?.projectDuration??output?.audio_track.target_duration_seconds??0
 const savedRecordings=data?.voices.filter(v=>v.projectId===projectId&&v.mock===data.mock&&isElevenLabsVoice(v)&&
  v.language===data.projectLanguage&&v.status==='completed'&&(v.mock||!!v.audioKey))??[]
 const selectedRecording=savedRecordingId?savedRecordings.find(v=>v.id===savedRecordingId):savedRecordings[0]
 const videoVoices=usesRecording?(selectedRecording?[selectedRecording]:[]):data?.voices??[]
 const automaticEligibility=data?videoEligibility({route,projectId,language:data.projectLanguage,mock:data.mock,klingConfigured:data.videoConfigured,image,voices:videoVoices,allowSimulation:data.mock}):null
 const targetDuration=(usesRecording||(!native&&manualVideoDuration!==null&&manualVideoDuration>KLING_MAX_VIDEO_SECONDS)?null:manualVideoDuration)??(automaticEligibility?.voiceId?automaticEligibility.duration:(data?.projectDuration??5))
 const eligibility=data?videoEligibility({route,projectId,duration:usesRecording?undefined:targetDuration,language:data.projectLanguage,mock:data.mock,klingConfigured:data.videoConfigured,image,voices:videoVoices,allowSimulation:data.mock}):null
 const maximumVideoDuration=native?KLING_NATIVE_MAX_SECONDS:KLING_MAX_VIDEO_SECONDS
 const speechLanguage=isKlingNativeLanguage(data?.projectLanguage)?klingNativeLanguages[data.projectLanguage]:null
 const approvalKey=JSON.stringify([projectId,image?.id,data?.projectLanguage,targetDuration,script,motionPrompt])
 const speechApproved=speechApproval===approvalKey
 const estimate=klingEstimate(targetDuration,usesRecording)
 const hasMatchingFootage=usesRecording&&data?.videos.some(job=>job.motionModel===KLING_NATIVE_MODEL&&job.imageGenerationId===image?.id&&job.duration===targetDuration&&job.motionPrompt===motionPrompt.trim()&&!!job.motionVideoId&&!!job.motionTaskId&&Date.now()-Date.parse(job.motionAttemptedAt??job.createdAt)<30*86400000&&!!(job.motionKey||(['kling_native','broll'].includes(job.route??'')&&job.finalKey)))
 const funding=creditReport?(usesRecording?klingRecordingFunding(creditReport,targetDuration,!!hasMatchingFootage):klingSpeechFunding(creditReport,targetDuration)):null
 const canTryLipSyncOnce=usesRecording&&funding?.canTryLipSyncOnce===true
 const videoVoice=usesRecording?selectedRecording:data?.voices.find(v=>v.id===eligibility?.voiceId)
 const selectedRecordingUrl=selectedRecording?.audioKey&&!selectedRecording.mock
  ?selectedRecording.audioUrl||'/api/voiceover/'+selectedRecording.id+'/audio':null
 const minimumVideoDuration=automaticEligibility?.voiceDuration!==undefined?Math.max(KLING_MIN_VIDEO_SECONDS,Math.ceil(automaticEligibility.voiceDuration-1e-6)):KLING_MIN_VIDEO_SECONDS
 const existingVideoHasNewVoice = !native && (video?.route||'legacy_lipsync')===route && !showingEarlierVideo && !!finalUrl && !!video && !!eligibility?.voiceId && video.voiceoverGenerationId !== eligibility.voiceId
 const savedVideoMatchesInputs = !showingEarlierVideo && !!finalUrl && !!video && video.projectId === projectId && video.imageGenerationId === image?.id && (native?video.speech?.script===script&&video.speech?.language===data?.projectLanguage:video.voiceoverGenerationId===eligibility?.voiceId) && video.duration === targetDuration && (video.route||'legacy_lipsync')===route && video.motionPrompt===motionPrompt.trim()
 const videoActionLabel = canTryLipSyncOnce ? 'Try Kling Lip Sync once' : existingVideoHasNewVoice ? 'Generate with New Voice' : showingEarlierVideo ? 'Generate Video' : finalUrl && !savedVideoMatchesInputs ? 'Generate Updated Video' : finalUrl ? 'Regenerate Video' : 'Generate Video'
 const hasSavedFinish=!!video&&!video.mock&&isRecoverableVideoFinish(video)
 const canFinishSavedVideo=hasSavedFinish&&video.route===route
 const canUseVoice = !!data && (data.mock || (voiceProvider === 'openai' ? !!data.openAiVoiceConfigured : data.voiceProviderConfigured && (customVoice ? !!voiceId.trim() : data.defaultVoiceConfigured)))
 const voiceDisabledReason = !data ? 'Checking voice configuration…'
  : !projectId || !output ? 'Generate a creative direction first.'
  : !data.mock && voiceProvider === 'openai' && !data.openAiVoiceConfigured ? 'OpenAI voice requires a valid OPENAI_API_KEY in Cloudflare.'
  : !data.mock && voiceProvider === 'elevenlabs' && !data.voiceProviderConfigured ? 'ElevenLabs is not configured. Select OpenAI or configure ElevenLabs.'
  : !data.mock && voiceProvider === 'elevenlabs' && customVoice && !voiceId.trim() ? 'Enter the custom voice ID, or turn off Use another voice to use the workspace voice.'
  : !data.mock && voiceProvider === 'elevenlabs' && !customVoice && !data.defaultVoiceConfigured ? 'The workspace voice is not configured. Choose Use another voice or select OpenAI.'
  : !script.trim() ? 'Enter the script you want to hear.'
  : !approved ? 'Approve the script to enable voice generation.' : ''
 const videoDisabledReason = !data ? 'Checking video configuration…'
  : !methodAccess || methodAccess[route]?.status!=='ready' ? methodAccess?.[route]?.reason||'Refresh Synapse to load the speech methods.'
  : !motionDraftReady ? 'Loading saved motion direction…'
  : !motionPrompt.trim() ? 'Enter a motion direction prompt before generating video.'
  : eligibility?.reason || (native
   ? !data.mock&&funding?.status!=='ready' ? funding?.reason||'Checking Kling 4.0 credits…'
   : !script.trim() ? 'Enter the spoken script for this video.'
   : !speechApproved ? 'Approve the script to enable video generation.' : ''
   : !data.mock&&funding?.status!=='ready'&&!canTryLipSyncOnce ? funding?.reason||'Checking Kling Lip Sync credits…' : '')
 const voiceNeedsAttention=!native&&!!eligibility?.reason&&/voice|audio/i.test(eligibility.reason)&&!/choose at least|longer video length/i.test(eligibility.reason)
 const videoStage = video?.status === 'motion_ready' ? 'lip_syncing' : video?.status
 const voiceStatus = voice?.status === 'completed'
  ? voice.mock ? 'Voice simulation complete — no audio generated' : audioUrl ? 'Voice ready' : 'Voice result unavailable'
  : voice?.status === 'failed' ? 'Voice needs attention' : voice?.status === 'queued' ? 'Preparing voice' : 'Generating voice'
 const activeSteps=video?.route==='avatar'||video?.route==='broll'||video?.route==='kling_native'?['queued','generating_motion','saving_video','completed']:videoSteps
 const stageLabel=(s:string)=>s==='generating_motion'&&video?.route==='kling_native'?'Generating video and speech':s==='generating_motion'&&video?.route==='avatar'?'Generating talking head':videoStages[s]
 const videoStatus = video?.status === 'completed' && !video.mock && (!finalUrl || showingEarlierVideo)
  ? 'Video result unavailable' : video ? video.mock
   ? video.status === 'completed' ? 'Video simulation complete — no MP4 generated' : 'Simulation: ' + videoStages[video.status]
   : stageLabel(video.status) : ''

 return <section className="studio-panel phase2-panel" aria-label={stage + ' workspace'}>
  <header className="panel-heading">
   <h2>{stage}</h2>
   {data?.mock && <span className="quiet-badge">Mock mode</span>}
   {stage==='Video'&&finalUrl&&<a className="primary phase2-download" href={finalUrl+(finalUrl.includes('?')?'&':'?')+'download'} download><ArrowDownToLine size={16} />Download MP4</a>}
  </header>
  <div ref={contentRef} className="panel-scroll phase2-content">
   {!projectId || !output ? <p>Generate a creative direction first. Your saved script and motion direction will appear here.</p> : <>
    {data?.mock && <p className="inline-note">Test mode: simulated stages and timestamps only. No paid requests or generated audio/video.</p>}
    {stage === 'Voice' ? <>
     <div className="phase2-result" aria-label="Voice result">
      {!voice ? <p className="quiet-note">No voice generated yet.</p> : <>
       <p className="phase2-status" role="status">{voiceStatus}</p>
       {audioUrl && <audio controls preload="metadata" src={audioUrl} onError={() => setAudioError('The saved audio could not be loaded. Refresh to check your sign-in and the saved result.')} />}
       {voice.durationSeconds !== undefined && <p className="phase2-meta">{voice.durationSeconds.toFixed(2)}s · {voice.provider === 'openai' ? 'OpenAI voice · Word timing unavailable' : voice.wordTimestamps.length + ' word timestamps'}{voice.mock ? ' · simulated' : ''}</p>}
       {voice.error && <p className="inline-note" role="alert">{voice.error}</p>}
       {voice.status === 'completed' && !voice.mock && !audioUrl && <p className="inline-note" role="alert">The completed request did not include saved audio. Refresh to check the latest server result.</p>}
       {audioError && <p className="inline-note" role="alert">{audioError}</p>}
       {voice.script !== script.trim() && <p className="quiet-note">Script changed. Generate a new voice to use this draft in video.</p>}
      </>}
     </div>
     <label htmlFor="approved-script">Script to approve</label>
     <textarea id="approved-script" value={script} dir="auto" rows={7} maxLength={1000} disabled={busy || voiceBusy} onChange={e => edit(e.target.value)} />
     <p className="phase2-meta">{output.audio_track.language} · {voiceTargetDuration || output.audio_track.target_duration_seconds}s target</p>
     {!data?.mock && <label htmlFor="voice-provider">Voice provider<select id="voice-provider" value={voiceProvider} disabled={busy || voiceBusy} onChange={e => { setVoiceProvider(e.target.value as VoiceProviderName); setApproved(false) }}><option value="elevenlabs">ElevenLabs</option><option value="openai" disabled={!data?.openAiVoiceConfigured}>OpenAI</option></select></label>}
     {voice?.error && /payment_issue/i.test(voice.error) && voiceProvider==='elevenlabs' && data?.openAiVoiceConfigured && <p className="quiet-note">Choose OpenAI to generate a voice while ElevenLabs billing is unresolved.</p>}
     {voiceProvider==='openai' && <p className="quiet-note">Uses the workspace AI voice. OpenAI speech does not include word timestamps.</p>}
     {voiceProvider==='elevenlabs' && data?.defaultVoiceConfigured && !customVoice && <p className="quiet-note">Workspace voice selected. Your configured ElevenLabs voice will be used automatically.</p>}
     {voiceProvider==='elevenlabs' && <label className="phase2-choice"><input type="checkbox" checked={customVoice} disabled={busy || voiceBusy} onChange={e => { setCustomVoice(e.target.checked); setApproved(false) }} />Use another voice</label>}
     {voiceProvider==='elevenlabs' && customVoice && <label htmlFor="voice-id">Custom voice ID<input id="voice-id" value={voiceId} maxLength={100} disabled={busy || voiceBusy} onChange={e => { setVoiceId(e.target.value); setApproved(false) }} /></label>}
     <label className="phase2-approval"><input type="checkbox" checked={approved} disabled={busy || voiceBusy} onChange={e => setApproved(e.target.checked)} />I approve this script for voice generation.</label>
     {voiceDisabledReason && !voiceBusy && <p className="quiet-note">{voiceDisabledReason}</p>}
     <p className="quiet-note">One voice request per click. Timing mismatches stop the workflow; they never trigger automatic regeneration.</p>
    </> : <>
     <div className="phase2-result" aria-label="Video result">
      {!video ? <>
       <p className="quiet-note">No generated video yet.</p>
       {voiceNeedsAttention && onOpenVoice && <div className="phase2-recovery-actions"><button className="text-action" onClick={onOpenVoice}>Open Voice to fix or regenerate audio</button></div>}
      </> : <>
       <p className="phase2-status" role="status">{previousAttemptDifferentMethod&&video.status==='failed'?'Previous attempt failed':videoStatus}</p>
       {video.status==='failed'&&<p className="quiet-note">Failed attempt: {previousVideoMethod?.label}</p>}
       {existingVideoHasNewVoice && <p className="quiet-note">This video uses a different recording. Generate with New Voice uses the selected ElevenLabs recording.</p>}
       {finalUrl && <>
        {showingEarlierVideo && <p className="quiet-note">Previous saved video</p>}
        {savedVideo?.route==='broll'&&<p className="phase2-meta">Saved result: {klingVideoMethod('broll',savedVideo.motionModel).label} · silent B-roll</p>}
        {savedVideo?.route==='kling_native'&&<p className="phase2-meta">Saved result: Kling 4.0 native speech · Kling-generated audio</p>}
        {savedVideo?.route==='kling_lipsync'&&<p className="phase2-meta">Saved result: Kling 4.0 footage · Kling Lip Sync with saved voice</p>}
        {savedVideo?.route==='avatar'&&<p className="phase2-meta">Saved result: Kling Avatar · recording-driven speech</p>}
        <video key={finalUrl} controls playsInline preload="metadata" src={finalUrl} onError={() => setVideoError('The saved video could not be loaded. Refresh to check your sign-in and the saved result.')} />
        {savedVideo?.videoFinishing&&<p className="phase2-meta">{savedVideo.videoFinishing.finalDuration.toFixed(2)}s · saved video{savedVideo.videoFinishing.removedTailSeconds>0?' · Extra silent footage removed':''}</p>}
       </>}
       {video.error && (previousAttemptDifferentMethod?<details className="quiet-note"><summary>Previous attempt details</summary><p>{video.error}</p></details>:<p className="inline-note" role="alert">{video.error}</p>)}
       {hasSavedFinish && <>
        <p className="quiet-note">{video.route==='broll'?'Finish saved video removes the generated audio track and saves the existing footage as a silent clip.':'Finish saved video reuses this result and removes extra footage after its recording.'} No new generation or paid request is made.</p>
        {!canFinishSavedVideo&&<button className="secondary" disabled={busy||videoBusy} onClick={()=>void finishSavedVideo()}>Finish saved video</button>}
        {canFinishSavedVideo&&!videoDisabledReason&&<div className="phase2-recovery-actions"><button className="text-action" disabled={busy||videoBusy} onClick={()=>void submit('video',true)}>Generate new video</button><p className="quiet-note">Starts a new paid generation; saved output remains available.</p></div>}
       </>}
       {video.status === 'completed' && !video.mock && (!finalUrl || showingEarlierVideo) && <p className="inline-note" role="alert">The completed request did not include a saved MP4. Refresh to check the latest server result.</p>}
       {videoError && <p className="inline-note" role="alert">{videoError}</p>}
       {video.status !== 'failed' && <ol className="phase2-steps">{activeSteps.map(s => <li key={s} aria-current={videoStage === s ? 'step' : undefined}>{video.mock && s === 'completed' ? 'Simulation complete' : stageLabel(s)}</li>)}</ol>}
      </>}
     </div>
     <label htmlFor="video-method">Video method
      <select id="video-method" value={route} disabled={!data||busy||videoBusy} onChange={e=>chooseVideoMethod(e.target.value as StudioVideoRoute)}>
       <option value="kling_native">Kling 4.0 Native Audio</option>
       <option value="kling_lipsync">Kling 4.0 + Kling Lip Sync</option>
      </select>
     </label>
     {native?<p className="quiet-note">Kling creates the presenter’s voice and lip movements from the saved image and script. {speechLanguage&&'Spoken language: '+speechLanguage+'.'}</p>
      :<p className="quiet-note">Kling synchronizes the presenter to your original ElevenLabs MP3. Matching Kling footage can be reused.</p>}
     {usesRecording&&savedRecordings.length>1&&<label htmlFor="saved-recording">ElevenLabs recording
      <select id="saved-recording" value={selectedRecording?.id??''} disabled={busy||videoBusy} onChange={e=>{setSavedRecordingId(e.target.value);setError('')}}>
       {!selectedRecording&&<option value="" disabled>Choose a saved recording</option>}
       {savedRecordings.map((recording,index)=><option key={recording.id} value={recording.id}>{index===0?'Latest · ':''}{new Date(recording.createdAt).toLocaleString()} · {recording.durationSeconds?.toFixed(2)??'—'}s</option>)}
      </select>
     </label>}
     {usesRecording&&selectedRecordingUrl&&<div className="phase2-result">
      <audio key={selectedRecordingUrl} aria-label="Selected ElevenLabs recording" controls preload="none" src={selectedRecordingUrl} />
     </div>}
     {native&&data?.projectLanguage==='ar-MA'&&<p className="quiet-note">Darija pronunciation and lip sync in Kling native speech are unverified.</p>}
     {native&&<div className="video-motion-editor">
      <label htmlFor="kling-spoken-script">Spoken script</label>
      <textarea id="kling-spoken-script" dir="auto" rows={4} maxLength={KLING_NATIVE_SCRIPT_LIMIT} disabled={busy||videoBusy} value={script} onChange={e=>edit(e.target.value)} />
      <label className="phase2-approval"><input type="checkbox" checked={speechApproved} disabled={busy||videoBusy||!speechLanguage||!script.trim()} onChange={e=>setSpeechApproval(e.target.checked?approvalKey:'')} />I approve this script for Kling to speak.</label>
     </div>}
     <div className="video-motion-editor" aria-label="Motion direction editor">
      <h3>Motion Direction</h3>
      <label htmlFor="video-motion-prompt">Prompt</label>
      <textarea id="video-motion-prompt" rows={5} maxLength={800} disabled={busy||videoBusy} value={motionPrompt} onChange={e=>editMotion(e.target.value)} />
     </div>
     {!usesRecording&&<div className="phase2-duration-control">
      <label htmlFor="video-duration">Video length</label>
      <select id="video-duration" value={manualVideoDuration===null||manualVideoDuration>maximumVideoDuration?'match':String(manualVideoDuration)} disabled={busy||videoBusy} onChange={e=>chooseVideoDuration(e.target.value)}>
       <option value="match">{native?'Project length ('+(data?.projectDuration??5)+'s)':automaticEligibility?.voiceDuration!==undefined?'Match voice ('+automaticEligibility.voiceDuration.toFixed(2)+'s → '+automaticEligibility.duration+'s)':'Match voice duration'}</option>
       {Array.from({length:maximumVideoDuration-KLING_MIN_VIDEO_SECONDS+1},(_,index)=>KLING_MIN_VIDEO_SECONDS+index).map(seconds=><option key={seconds} value={seconds} disabled={seconds<minimumVideoDuration}>{seconds} seconds</option>)}
      </select>
      <small>{native?'Choose a length that fits the whole spoken script.':'Match voice is automatic. Kling uses whole seconds from 3–15; fractional voice lengths round up so speech fits.'}</small>
     </div>}
     <p className="phase2-meta">{targetDuration}s · 720p · {native?'Kling-generated speech':'Original ElevenLabs recording'}</p>
     {(!usesRecording||selectedRecording)&&<p className="quiet-note">Estimated cost: {data?.mock?'0 Kling units in simulation':usesRecording?'up to '+estimate.total+' Kling units ('+estimate.footage+' footage + '+estimate.face+' face recognition + '+estimate.lip+' lip sync). Reusing footage costs about '+klingEstimate(targetDuration,true,true).total+' units.':estimate.total+' Kling units'}.</p>}
     {videoVoice && <p className="quiet-note">Using saved voice: {videoVoice.durationSeconds?.toFixed(2) || '—'}s{videoVoice.mock ? ' · simulated' : ''}</p>}

    </>}
   </>}
  </div>
  <footer className="thinker-footer">
   {stage==='Video'&&canTryLipSyncOnce&&!videoDisabledReason&&!busy&&!videoBusy&&<p className="quiet-note phase2-submit-error" role="note">{funding?.reason} One attempt is estimated at up to {estimate.total} Kling units. Kling can charge for footage or face recognition even if lip sync fails.</p>}
   {stage==='Video'&&videoDisabledReason&&!busy&&!videoBusy&&!canFinishSavedVideo&&<p className="quiet-note phase2-submit-error" aria-live="polite">{videoDisabledReason}</p>}
   {error && <p className="inline-note phase2-submit-error" role="alert">{error}</p>}<div className="thinker-actions">
   {stage === 'Voice'
    ? <button className="primary" disabled={!data || !projectId || !output || !approved || !script.trim() || busy || voiceBusy || !canUseVoice} onClick={() => void submit('voice')}>{busy || voiceBusy ? data?.mock ? 'Simulating voice…' : 'Generating voice…' : data?.mock ? 'Run voice simulation' : voiceReady && voice && !voice.mock ? 'Regenerate Voice' : 'Generate Voice'}</button>
    : <button className="primary" disabled={(!canFinishSavedVideo&&!!videoDisabledReason) || busy || videoBusy} onClick={() => void (canFinishSavedVideo?finishSavedVideo():submit('video'))}>{busy || videoBusy ? data?.mock ? 'Simulating video…' : 'Video in progress…' : data?.mock ? 'Run video simulation' : canFinishSavedVideo ? 'Finish saved video' : videoActionLabel}</button>}
   <button className="text-action" disabled={!projectId || busy} onClick={() => void load().then(() => {setError('');if(stage==='Video')setCreditRefresh(n=>n+1)}).catch(e => setError(e.message))}><RefreshCw size={14} />Refresh</button>
  </div>{stage==='Video'&&<p className="quiet-note">Next request: {method.label}</p>}</footer>
 </section>
}

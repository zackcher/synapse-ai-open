import { useCallback, useEffect, useState } from 'react'
import { Layers3, Image, Video, RefreshCw } from 'lucide-react'
import type { Snapshot } from '../../shared/types'
import { api } from './api'
import ImageStudio from './ImageStudio'
import type { StudioSection } from './StudioWorkspace'

export default function App() {
 const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState('')
 const [section,setSection]=useState<StudioSection>('Create'),[videoStudio,setVideoStudio]=useState(false)
 const [requestedStage,setRequestedStage]=useState<{stage:'Visuals'|'Video';serial:number}|null>(null)
 function switchStudio(video:boolean){setSection('Create');setVideoStudio(video);setRequestedStage(v=>({stage:video?'Video':'Visuals',serial:(v?.serial||0)+1}))}
 const refresh=useCallback(async()=>{const next=await api.invoke('snapshot',undefined);setData(next);return next},[])
 useEffect(()=>{void refresh().catch(()=>setError('We could not open your workspace. Check your connection or sign in again.'))},[refresh])
 return <div className="synapse-app pipeline-app">
  <header className="app-nav">
   <button className="synapse-brand" onClick={()=>setSection('Create')} aria-label="Synapse AI home"><span className="logo-symbol"><Layers3 size={25}/></span>Synapse <span>AI</span></button>
   <nav className="main-navigation" aria-label="Main navigation">{(['Create','Projects','Assets','Brand Kit'] as const).map(name=><button key={name} aria-current={section===name?'page':undefined} onClick={()=>setSection(name)}>{name}</button>)}</nav>
   <nav className="tool-switcher" aria-label="Studios"><button className={!videoStudio?'active':''} aria-current={!videoStudio?'page':undefined} onClick={()=>switchStudio(false)}><Image size={16}/>Image Studio</button><button className={videoStudio?'active':''} aria-current={videoStudio?'page':undefined} onClick={()=>switchStudio(true)}><Video size={17}/>UGC Video Studio</button></nav>
  </header>
  {error&&<div className="app-error" role="alert"><span>{error}</span><button onClick={()=>void refresh().then(()=>setError('')).catch(()=>setError('Your workspace is still unavailable. Check your connection and try again.'))}><RefreshCw size={15}/>Retry connection</button></div>}
  {!data?<main className="boot"><Layers3 size={36}/><h1>Your creative space.</h1><p role="status">Opening Synapse…</p></main>:<ImageStudio data={data} refresh={refresh} section={section} onSection={setSection} requestedStage={requestedStage} onStageChange={s=>setVideoStudio(s==='Voice'||s==='Video')}/>}
 </div>
}

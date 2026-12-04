import React,{useEffect,useMemo,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {Search,X,ChevronRight} from 'lucide-react';
import {useFeed,usePlayer,useHeatSelection,matching,timelineViewport,detailViewport,zoomViewport,formatDateTime} from './live';
import {bubbleHeatValues,hasHeatCoverage,sampleOverviewHeat} from './scrub-heat.js';
import {MIN_NAVIGABLE_TOPIC_HEAT,overviewBubbleTopics} from './overview-bubbles.js';
import {BubbleMap,Timeline} from './charts';
import {ViewportBar} from './viewport-bar';
import {PlaybackControls} from './playback-controls.jsx';
import {TopicPage} from './topic-page';
import {loadViewSettings,saveViewSettings} from './view-settings.js';
import './style.css';
import {RETENTION,STEP} from '../shared/catalog';
const NO_ADMISSIONS=[];
function App(){
 const {data,status,retry}=useFeed(),player=usePlayer(data,status);
 const [preview,setPreview]=useState(null);
 const [scrubbing,setScrubbing]=useState(false),[selected,setSelected]=useState(null),[query,setQuery]=useState(''),[searchOpen,setSearchOpen]=useState(false),[overviewWindow,setOverviewWindow]=useState({end:null,span:RETENTION}),[detailWindow,setDetailWindow]=useState(null),[info,setInfo]=useState(false),[enter,setEnter]=useState(null),[departing,setDeparting]=useState(null);
 const [tuning,setTuning]=useState(loadViewSettings);
 const [reduced,setReduced]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches),infoRef=useRef(null);
 useEffect(()=>{saveViewSettings(tuning);},[tuning]);
 useEffect(()=>{if(!searchOpen)return;const dismiss=e=>{if(!e.target.closest('.search-wrap'))setSearchOpen(false);};document.addEventListener('pointerdown',dismiss);return()=>document.removeEventListener('pointerdown',dismiss);},[searchOpen]);
 useEffect(()=>{const m=matchMedia('(prefers-reduced-motion: reduce)'),change=()=>setReduced(m.matches);m.addEventListener('change',change);return()=>m.removeEventListener('change',change);},[]);
 useEffect(()=>{if(!info)return;const prev=document.activeElement;infoRef.current.querySelector('button').focus();const key=e=>{if(e.key==='Escape')setInfo(false);if(e.key==='Tab'){const a=infoRef.current.querySelectorAll('button,a');if(e.shiftKey&&document.activeElement===a[0]){e.preventDefault();a[a.length-1].focus();}else if(!e.shiftKey&&document.activeElement===a[a.length-1]){e.preventDefault();a[0].focus();}}};document.addEventListener('keydown',key);return()=>{document.removeEventListener('keydown',key);prev?.focus();};},[info]);
 const time=player.time||data?.heatState?.time||data?.frames.at(-1)?.time||Date.now(),edge=player.edge||time,oldest=player.oldest??time-RETENTION,topics=data?.topics||[],topic=topics.find(q=>q.id===selected);
 const heat=useHeatSelection(topic?null:data,player,time,scrubbing);
 const first=topic?Math.max(oldest,topic.bornAt):oldest;
 const last=Math.max(first+STEP,edge);
 const overviewFor=window=>timelineViewport(window.end??time,window.span,first,last);
 const detailFor=window=>detailViewport(topic.bornAt,time,oldest,last,'auto',window);
 const viewport=topic?detailFor(detailWindow):overviewFor(overviewWindow),{span,end}=viewport;
 const liveHeat=data?.heatState,source=liveHeat?.source;
 const matchingPreview=preview?.historyRevision===liveHeat?.historyRevision
  &&preview?.source?.id===source?.id&&preview?.source?.streamId===source?.streamId;
 const useExact=(!player.isReplay&&player.mode==='live')||(!scrubbing&&heat?.time===Math.floor(time/1000)*1000);
 const previewValues=!useExact&&matchingPreview&&hasHeatCoverage(liveHeat,time)?sampleOverviewHeat(preview,time,liveHeat):null;
 const values=useExact?bubbleHeatValues(heat):previewValues??{};
 const filtered=useMemo(()=>topics.filter(q=>matching(q,query)),[topics,query]);
 const searching=Boolean(query.trim());
 const admissions=liveHeat?.admissions??NO_ADMISSIONS;
 const shown=overviewBubbleTopics(filtered,values,time,admissions);
 const previewTarget=useRef(null);
 if(previewTarget.current===null){
  const params=new URLSearchParams(location.search);
  previewTarget.current=params.get('topic')??false;
 }
 useEffect(()=>{
  const target=previewTarget.current;
  if(selected||!target)return;
  const requested=topics.find(item=>item.id===target&&item.bornAt<=edge);
  if(!requested)return;
  previewTarget.current=false;
  if(player.isReplay)player.seek(Math.min(edge,requested.bornAt+(requested.endsAt-requested.bornAt)*.70));
  setSelected(requested.id);
 },[topics,edge,selected,player.isReplay]);
 const chartTopics=useMemo(()=>{
  const admitted=new Set(admissions.map(({id})=>id));
  return topics.filter(topic=>admitted.has(topic.id)).sort((a,b)=>a.bornAt-b.bornAt||a.id.localeCompare(b.id));
 },[topics,admissions]);
 const milestones=data?.heatState?.milestones??data?.events;
 const allTopicEvents=useMemo(()=>milestones?.filter(event=>event.topicId===selected)??[],[milestones,selected]);
 const openTopic=(id,source=null)=>{if(!id||id===selected)return;const target=topics.find(q=>q.id===id);if(!target)return;
  const from={topics:chartTopics,end,span};
  if(time<target.bornAt||time>target.endsAt&&(values[id]?.heat??0)<MIN_NAVIGABLE_TOPIC_HEAT)player.seek(Math.min(edge,target.bornAt+(target.endsAt-target.bornAt)*.35));
  else if(player.isReplay)player.pause();
  const rect=source?{x:source.x,y:source.y,w:source.width??source.w,h:source.height??source.h}:null;
  setSearchOpen(false);
  if(!reduced&&rect){
   setDeparting(id);
   const enterNext={topicId:id,sourceRect:rect,from,startedAt:performance.now()};
   setTimeout(()=>{flushSync(()=>{setSelected(id);setDetailWindow(null);setEnter(enterNext);setDeparting(null);});},tuning.departMs);
  }else flushSync(()=>{setSelected(id);setDetailWindow(null);setEnter(null);});
 };
 const back=()=>{if(!selected)return;setDeparting(null);const change=()=>flushSync(()=>{setSelected(null);setEnter(null);setDetailWindow(null);});if(document.startViewTransition&&!reduced)document.startViewTransition(change);else change();};
 const seek=t=>{if(topic)setDetailWindow(viewport);else setOverviewWindow(viewport);player.seek(t);};
 const updateViewport=transform=>{
  const update=(window,resolve)=>{
   const current=resolve(window),next=transform(current);
   return next.end===current.end&&next.span===current.span?window:next;
  };
  if(topic)setDetailWindow(window=>update(window,detailFor));else setOverviewWindow(window=>update(window,overviewFor));
 };
 const pan=t=>updateViewport(current=>timelineViewport(t,current.span,first,last));
 const interact=active=>{
  setScrubbing(active);
  if(active&&player.isReplay)player.pause();
 };
 const goLive=()=>{
  if(player.isReplay){
   if(player.mode==='live')player.pause();
   else{
    if(!topic)setOverviewWindow({end:null,span:RETENTION});
    player.live();
   }
   return;
  }
  setOverviewWindow(window=>({...window,end:null}));setDetailWindow(null);setEnter(null);player.live();};
 const zoomTimeline=(scale,fraction)=>updateViewport(current=>zoomViewport(current,scale,fraction,first,last,{stopAtStart:!!topic}));
 return <>
 {!data?<main className="loading"><span className="loading-dot"/><h1>{status==='error'?'暂时无法连接':status==='preparing'?'正在准备演示历史':'正在连接'}</h1><p>观潮</p>{status==='error'&&<button onClick={retry}>重新连接</button>}</main>:
  topic?<TopicPage key={topic.id} topic={topic} time={time} edge={last} oldest={first} events={allTopicEvents} detail={viewport} status={status} player={player} heatData={data} heatRevision={data.heatState?.historyRevision} reduced={reduced} enter={enter} tuning={tuning} corpus={data.corpus} onTuning={(key,value)=>setTuning(t=>({...t,[key]:value}))} onEntered={()=>setEnter(null)} onBack={back} onAbout={()=>setInfo(true)} onSeek={seek} onPan={pan} onZoom={zoomTimeline} onLive={goLive}/>:
  <main className="main overview-page" style={{'--depart-ms':`${tuning.departMs}ms`}}><div className="page-content" key="overview">
   <section className="panel bubble-panel">
    <div className="overview-overlay"><div className="brand floating-brand"><span className="brand-mark" aria-hidden="true"><i/><i/><i/></span><strong>观潮</strong></div>
    <div className="search-wrap" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setSearchOpen(false);}}><label className="search"><Search size={tuning.iconSearch} strokeWidth={tuning.iconStroke}/><input aria-label="搜索话题" placeholder="搜索话题" value={query} onFocus={()=>setSearchOpen(true)} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>e.key==='Escape'&&setSearchOpen(false)}/>{query&&<button aria-label="清空搜索" onClick={()=>setQuery('')}><X size={tuning.iconClear} strokeWidth={tuning.iconStroke}/></button>}</label>{searchOpen&&<div className="search-suggestions">{(searching?filtered.slice(-6).reverse():shown.slice(0,4)).map(q=><button key={q.id} onClick={e=>{setSearchOpen(false);openTopic(q.id,e.currentTarget.getBoundingClientRect());}}>{q.title}<ChevronRight size={tuning.iconChevron} strokeWidth={tuning.iconStroke}/></button>)}{searching&&!filtered.length&&<p>未找到话题</p>}</div>}</div></div>
    <BubbleMap scrubbing={scrubbing} topics={shown} values={values} admissions={admissions} time={time} live={player.mode==='live'&&player.edgeLabel==='现在'} reduced={reduced} cameraScope={JSON.stringify([source?.id,source?.streamId,query])} onOpen={openTopic} departingId={departing}/>
   </section>
   <section className="panel flow-panel"><div className="section-heading"><h2>话题热度</h2><div className="chart-tools"><time className="playhead-time">{formatDateTime(time)}</time><PlaybackControls player={player} onToggle={goLive} iconSize={tuning.iconRadio} strokeWidth={tuning.iconStroke}/></div></div>
    <div className="chart-box"><Timeline topics={chartTopics} heatRevision={data.heatState?.historyRevision} time={time} end={end} span={span} onSeek={seek} onPan={pan} onZoom={zoomTimeline} wheelZoom onInteractionChange={interact} onPreview={setPreview}/></div>
    <ViewportBar oldest={first} edge={last} end={end} span={span} onPan={pan}/>
   </section>
  </div></main>}
 {info&&<div className="modal-overlay" onClick={e=>e.target===e.currentTarget&&setInfo(false)}><section className="about-modal" ref={infoRef} role="dialog" aria-modal="true" aria-labelledby="about-title"><button className="modal-close icon-button" aria-label="关闭说明" onClick={()=>setInfo(false)}><X size={tuning.iconModalClose} strokeWidth={tuning.iconStroke}/></button><h2 id="about-title">观潮</h2><p>{player.isReplay?'七天模拟历史回放':data?.source?.kind==='demo'?'模拟数据':'平台数据'}</p></section></div>}
 </>;
}
createRoot(document.getElementById('root')).render(<App/>);

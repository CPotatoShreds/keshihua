import {apiFetch} from './api-fetch.js';
import {useEffect,useRef,useState} from 'react';
import {STEP,RETENTION} from '../shared/catalog.js';
import {sampleTopicHeatSeries} from './scrub-heat.js';
export function mergeFeed(previous,message,replace=false){
 const prior=replace?null:previous;
 const all=new Map((prior?.frames||[]).map(f=>[f.seq,f]));for(const f of message.frames||[])all.set(f.seq,f);
 const sorted=[...all.values()].sort((a,b)=>a.seq-b.seq),latest=sorted.at(-1)?.time||0,oldest=latest-RETENTION;
 const topics=new Map((prior?.topics||[]).map(q=>[q.id,q]));for(const q of message.topics||[])topics.set(q.id,q);
 const events=new Map((prior?.events||[]).map(e=>[e.id,e]));for(const e of message.events||[])events.set(e.id,e);
 const firstRetained=sorted.findIndex(f=>f.time>=oldest);
 const boundaries=new Set([...topics.values()].flatMap(q=>[q.bornAt,q.endsAt]));for(const e of events.values())boundaries.add(e.time);
 const heatVersion=message.heatVersion??previous?.heatVersion;
 const sameHeat=heatVersion===previous?.heatVersion;
 return {
  heatVersion,heatState:message.heatState??(sameHeat?previous?.heatState:null),
  source:message.source??previous?.source,
  replay:message.replay??prior?.replay??false,
  contentEpoch:message.contentEpoch??prior?.contentEpoch??0,
  frames:sorted.filter((f,i)=>f.time>=oldest&&(f.time>=latest-600000||f.time%3600000===0||boundaries.has(f.time)||i===firstRetained)),
  topics:[...topics.values()].filter(q=>q.endsAt+86400000>=oldest).sort((a,b)=>a.bornAt-b.bornAt),
  events:[...events.values()].filter(e=>e.time>=oldest).sort((a,b)=>a.time-b.time),
  retentionStart:message.retentionStart??previous?.retentionStart??latest-RETENTION,
  corpus:message.corpus??previous?.corpus??null,
  receivedAt:previous?.frames.at(-1)?.time===latest?previous.receivedAt:performance.now()
 };
}
export function matching(q,query){return query.trim().toLowerCase().split(/\s+/).every(t=>(q.title+' '+q.description+' '+q.tags.join(' ')).toLowerCase().includes(t));}
export function clampViewport(end,span,oldest,latest){return Math.min(latest,Math.max(oldest+span,Math.min(latest,end)));}
export function timelineSampling(end,span,plotWidth){
 const count=Math.max(100,Math.ceil(plotWidth/3));
 const step=60000*Math.max(1,Math.ceil(span/count/60000));
 const start=Math.floor((end-span)/step)*step;
 return {start,step,first:-1,last:Math.ceil(span/step)+2,shift:start-(end-span)};
}

export function timelineViewport(end,requested,oldest,latest){
 const available=latest-oldest;
 const span=Math.min(available,Math.max(STEP,requested));
 const right=clampViewport(end,span,oldest,latest);
 return {start:right-span,end:right,span};
}
export function zoomViewport(viewport,scale,fraction,oldest,latest,{stopAtStart=false}={}){
 if(!Number.isFinite(scale)||scale<=0||!Number.isFinite(fraction))return viewport;
 const {start,end,span}=viewport,anchor=start+span*fraction;
 let maxSpan=latest-oldest;
 if(stopAtStart&&scale>1){
  if(start<=oldest+.01)return viewport;
  if(fraction>0)maxSpan=Math.min(maxSpan,(anchor-oldest)/fraction);
 }
 const minSpan=Math.min(60000,maxSpan,span);
 const next=Math.min(maxSpan,Math.max(minSpan,span*scale));
 if(Math.abs(next-span)<.01)return viewport;
 return timelineViewport(end+(next-span)*(1-fraction),next,oldest,latest);
}

// Selection freezes both boundaries of the detail chart.
export function detailViewport(bornAt,time,oldest,latest,range='auto',fixed=null){
 const first=Math.max(bornAt,oldest),right=Math.max(first+STEP,latest);
 const requested=fixed?.span??(range==='auto'?Math.max(STEP,time-first):range);
 return {...timelineViewport(fixed?.end??time,requested,first,right),truncated:bornAt<oldest};
}
export function stepPlayer(state,edge,oldest){
 if(state.mode==='live')return {...state,time:edge};
 return {...state,time:Math.max(oldest,state.time)};
}
export function useFeed(){
 const [data,setData]=useState(null),[status,setStatus]=useState('loading'),[retry,setRetry]=useState(0);
 useEffect(()=>{let stopped=false,stream,restart;const abort=new AbortController();
  const connect=async()=>{try{
   const response=await apiFetch('/api/snapshot',{signal:abort.signal});
   if(response.status===503){
    const pending=await response.json().catch(()=>null);
    if(stopped)return;
    if(pending?.error==='preparing_demo_history'){setStatus('preparing');restart=setTimeout(connect,2000);return;}
   }
   if(!response.ok)throw Error('snapshot');const snapshot=await response.json();if(stopped)return;
   setData(prev=>mergeFeed(prev,snapshot,true));
   if(snapshot.replay){setStatus('connected');return;}
   setStatus('connecting');
   stream=new EventSource('/api/stream?since='+snapshot.frames.at(-1).seq);
   const receive=replace=>e=>{if(stopped)return;try{const m=JSON.parse(e.data);setData(prev=>mergeFeed(prev,m,replace));setStatus('connected');}catch{setStatus('reconnecting');}};
   stream.addEventListener('frames',receive(false));stream.addEventListener('snapshot',receive(true));stream.onerror=()=>!stopped&&setStatus('reconnecting');
   stream.addEventListener('invalidate',e=>{if(stopped)return;try{
    const {contentEpoch}=JSON.parse(e.data);
    setData(prev=>prev&&({...prev,contentEpoch}));
   }catch{setStatus('reconnecting');}});
   stream.addEventListener('heat',e=>{if(stopped)return;try{
    const heatState=JSON.parse(e.data);
    setData(prev=>prev&&heatState.through>=(prev.heatState?.through??0)
     ?{...prev,heatState,source:heatState.source??prev.source,corpus:{...prev.corpus,status:heatState.status}}:prev);
   }catch{setStatus('reconnecting');}});
  }catch(e){if(stopped)return;setStatus('error');restart=setTimeout(connect,4000);}};
  connect();return()=>{stopped=true;abort.abort();stream?.close();clearTimeout(restart);};
 },[retry]);return {data,status,retry:()=>setRetry(n=>n+1)};
}
export const REPLAY_SPEED=96;

export function loopReplayTime(time,elapsed,start,end,speed=REPLAY_SPEED){
 const duration=end-start;
 if(duration<=0)return start;
 const offset=Math.max(0,Math.min(duration,time-start));
 return start+(offset+Math.max(0,elapsed)*speed)%duration;
}

export function usePlayer(data,connection){
 const [state,setState]=useState({time:0,mode:'live',speed:REPLAY_SPEED});
 const ref=useRef(state),feed=useRef(data),replayTick=useRef(null);
 feed.current=data;
 const update=change=>{
  ref.current=change(ref.current);
  setState(ref.current);
 };
 useEffect(()=>{
  let id;
  function frame(now){
   const current=feed.current,previous=ref.current;
   if(current?.frames.length){
    const edge=current.heatState?.through??current.frames.at(-1).time-STEP+Math.min(STEP,Math.max(0,now-current.receivedAt));
    if(current.replay){
     if(previous.mode==='live'&&(replayTick.current===null||now-replayTick.current>=250)){
      const start=current.replay.start??current.retentionStart,end=current.replay.end??edge;
      const time=loopReplayTime(previous.time||start,now-(replayTick.current??now),start,end,previous.speed);
      replayTick.current=now;
      update(s=>({...s,time,edge:end}));
     }
    }else{
     const next={...stepPlayer(previous,edge,current.retentionStart??current.frames[0].time),edge};
     if(next.time!==previous.time||next.edge!==previous.edge)update(()=>next);
    }
   }
   id=requestAnimationFrame(frame);
  }
  id=requestAnimationFrame(frame);
  return ()=>cancelAnimationFrame(id);
 },[]);
 const isReplay=Boolean(data?.replay);
 const heatStatus=data?.heatState?.status,edge=data?.replay?.end??data?.heatState?.through??state.edge;
 const oldest=data?.replay?.start??data?.retentionStart??data?.frames[0]?.time;
 const edgeLabel=heatStatus==='offline'||connection==='reconnecting'?'数据暂停':heatStatus==='connecting'?'语料接入中':'现在';
 const time=isReplay?(state.time||oldest):state.mode==='live'?edge??state.time:state.time;
 const seek=target=>{
  if(!Number.isFinite(target)||!Number.isFinite(edge)||!Number.isFinite(oldest))return;
  replayTick.current=null;
  update(s=>({...s,time:Math.max(oldest,Math.min(target,edge)),mode:'manual'}));
 };
 return {...state,time,edge,oldest,edgeLabel,isReplay,seek,
  pause:()=>seek(time),
  setSpeed:speed=>{if(Number.isFinite(speed)&&speed>0)update(s=>({...s,speed}));},
  live:()=>{
   replayTick.current=null;
   update(s=>({...s,time:isReplay?time:edge||s.time,mode:'live'}));
  }
 };
}

export function useHeatHistory(params,{delay=70,revision=0,endpoint='/api/heat/history'}={}){
 const key=params?new URLSearchParams(params).toString():'';
 const [state,setState]=useState({key:'',revision:null,result:null,error:false});
 const net=useRef({pending:null,controller:null,timer:null});
 useEffect(()=>{
  const n=net.current;
  if(!key){n.pending=null;clearTimeout(n.timer);return;}
  n.pending={key,revision,endpoint};
  const schedule=fn=>{clearTimeout(n.timer);if(delay>0)n.timer=setTimeout(fn,delay);else void fn();};
  const pump=async()=>{
   if(n.controller)return;
   const next=n.pending;
   if(!next)return;
   n.pending=null;
   const controller=new AbortController();
   n.controller=controller;
   try{
    const response=await apiFetch(next.endpoint+'?'+next.key,{signal:controller.signal});
    if(!response.ok)throw new Error('heat history');
    const result=await response.json();
    if(!controller.signal.aborted)setState({...next,result,error:false});
   }catch{
    if(!controller.signal.aborted)setState(previous=>({...previous,error:true}));
   }finally{
    if(n.controller===controller)n.controller=null;
    if(n.pending&&!controller.signal.aborted)schedule(()=>{void pump();});
   }
  };
  schedule(()=>{void pump();});
  return ()=>{clearTimeout(n.timer);};
 },[key,delay,revision,endpoint]);
 useEffect(()=>()=>{const n=net.current;clearTimeout(n.timer);n.controller?.abort();},[]);
 return key?state:{key:'',result:null,error:false};
}

function useTopicHeatSeries(topic,live,oldest,revisionMode){
 const scope=topic?JSON.stringify([topic.id,topic.bornAt,oldest,live?.source?.streamId,revisionMode,live?.historyRevision??0]):null;
 const maxTime=topic?topic.endsAt+86400000:0;
 // Refresh the tail in batches while keeping the previous covered samples.
 const end=Math.min(maxTime,Math.ceil((live?.through??maxTime)/60000)*60000);
 const [state,setState]=useState(null);
 useEffect(()=>{
  if(!scope)return;
  const controller=new AbortController();
  const params=new URLSearchParams({topicId:topic.id,from:String(Math.max(topic.bornAt,oldest??0)),to:String(end),revision:revisionMode});
  apiFetch('/api/heat/series?'+params,{signal:controller.signal})
   .then(response=>response.ok?response.json():null)
   .then(series=>{if(!controller.signal.aborted&&series)setState({scope,series});})
   .catch(()=>{});
  return ()=>controller.abort();
 },[scope,end]);
 return state?.scope===scope?state.series:null;
}

export function useHeatSelection(data,player,time,scrubbing=false,topic=null,revisionMode='latest'){
 const live=data?.heatState,revision=live?.historyRevision??0;
 const original=Boolean(topic)&&revisionMode==='original';
 const series=useTopicHeatSeries(topic,live,data?.retentionStart,revisionMode);
 const sampled=topic&&series?sampleTopicHeatSeries(series,time):null;
 const at=!data?.heatVersion||!original&&(!player.isReplay&&player.mode==='live'||time===live?.time)?null:Math.floor(time/1000)*1000;
 const local=sampled&&at!==null?{
  time,
  values:{[topic.id]:sampled.values},
  counts:{[topic.id]:sampled.counts},
  ...(sampled.emotions?{emotions:{[topic.id]:sampled.emotions}}:{}),
  historyRevision:revision,
  coverage:series.coverage??live?.coverage,
  heatScale:series.heatScale??live?.heatScale
 }:null;
 const request=at===null||scrubbing?null:{at,...(topic?{topicId:topic.id,revision:revisionMode}:{})};
 const history=useHeatHistory(request,{delay:32,revision});
 if(at===null)return live;
 const exact=request&&history.revision===revision&&history.key===new URLSearchParams(request).toString()?history.result:null;
 if(!topic)return exact;
 if(exact)return exact.available===false?{...exact,unavailable:true}:exact;
 return local??(series?.segments?{values:{},counts:{},emotions:{},unavailable:true}:null);
}
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
const minute=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,hour:'2-digit',minute:'2-digit'});
export const formatTime=t=>minute.format(t);
export const formatClock=t=>clock.format(t);
export const number=n=>n>=10000?(n/10000).toFixed(1)+'万':Math.round(n).toLocaleString('zh-CN');

const dateTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour12:false,hour:'2-digit',minute:'2-digit'});
const dateOnly=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'});
export const formatDateTime=t=>dateTime.format(t);
export const formatAxis=(t,span)=>span>=2*86400000?dateOnly.format(t):span>=86400000?dateTime.format(t):span<=5*60000?formatClock(t):formatTime(t);

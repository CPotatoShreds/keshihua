import React,{useEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,Info,Settings,X} from 'lucide-react';
import {animate} from 'motion';
import {formatDateTime,useHeatSelection} from './live';
import {Timeline} from './charts';
import {PlaybackControls} from './playback-controls.jsx';
import {TopicStage} from './topic-stage';
import {ViewportBar} from './viewport-bar';

const ease=p=>p<.5?2*p*p:1-2*(1-p)*(1-p);
export function TopicPage({topic,time,edge,oldest,events,detail,status,player,heatData,heatRevision,reduced,enter,tuning,corpus=null,onTuning,onEntered,onBack,onAbout,onSeek,onPan,onZoom,onLive}){
 const [progress,setProgress]=useState(enter?0:1),[hoverEvent,setHoverEvent]=useState(null),[pinnedEvent,setPinnedEvent]=useState(null),entered=useRef(onEntered);
 const [heldContentTime,setHeldContentTime]=useState(null),settingsDialog=useRef(null);
 const [face,setFace]=useState('cloud');
 const canRead=player.isReplay||status==='connected'&&corpus?.status==='live';
 const revisionMode=tuning.historyRevisionMode==='original'?'original':'latest';
 const heat=useHeatSelection(heatData,player,time,heldContentTime!==null,topic,revisionMode);
 entered.current=onEntered;
 useEffect(()=>{if(!enter||reduced){setProgress(1);return;}const chartEase=tuning.chartEase==='cubic'?[.22,.8,.24,1]:tuning.chartEase;const controls=animate(0,1,{duration:tuning.chartMs/1000,ease:chartEase,onUpdate:setProgress,onComplete:()=>entered.current?.()});return()=>controls.stop();},[enter,reduced,tuning.chartMs,tuning.chartEase]);
 const from=enter?.from,morph=enter&&!reduced?progress:1,stageTime=Math.floor(time/1000)*1000;
 const focus=Math.max(0,Math.min(1,morph/Math.max(.01,tuning.focusEnd)));
 const domain=ease(Math.max(0,Math.min(1,(morph-tuning.domainStart)/Math.max(.01,tuning.domainSpan))));
 const fade=ease(Math.max(0,Math.min(1,(morph-tuning.fadeStart)/Math.max(.01,tuning.fadeSpan))));
 const end=from?from.end+(detail.end-from.end)*domain:detail.end,span=from?from.span+(detail.span-from.span)*domain:detail.span;
 const morphTopics=useMemo(()=>from?[...new Map([...from.topics,topic].map(t=>[t.id,t])).values()]:[topic],[from,topic]);
 const seriesOpacity=useMemo(()=>from?Object.fromEntries(morphTopics.map(t=>[t.id,t.id===topic.id?1:Math.max(0,1-fade)])):null,[from,morphTopics,topic.id,fade]);
 const interactive=!enter||reduced||progress>=1,eventCard=hoverEvent||pinnedEvent;
 const selectEvent=event=>{setPinnedEvent(event);setHoverEvent(event);};
 const vars={
  '--stage-l':`${tuning.stageL}fr`,'--stage-r':`${tuning.stageR}fr`,'--stage-gap':`${tuning.stageGap}px`,
  '--chart-h':`${tuning.chartH}px`,'--chart-h-m':`${tuning.chartMH}px`,'--chart-h-s':`${tuning.chartSH}px`,
  '--topic-pad-x':`${tuning.topicPadX}px`,'--topic-pad-x-m':`${tuning.topicPadXM}px`,'--topic-pad-b':`${tuning.topicPadB}px`,
  '--header-h':`${tuning.headerH}px`,'--header-h-m':`${tuning.headerHM}px`,
  '--event-w':`${tuning.eventW}px`,
  '--header-fade-delay':`${tuning.headerFadeDelay}ms`,'--header-fade-dur':`${tuning.headerFadeDur}ms`,
 };
 return <main className="main topic-page" style={vars}>
  <header className="topic-header">
   <button className="topic-back" onClick={onBack} aria-label="返回总览"><ArrowLeft size={tuning.iconBack} strokeWidth={tuning.iconStroke}/></button>
   <i className="topic-marker" style={{background:topic.color}}/>
   <h1>{topic.title}</h1>
   <div className="topic-header-right">
    <span className={'connection '+(status==='connected'?'online':'')}><i/>{status==='connected'?'已连接':status==='reconnecting'?'正在重连':status==='error'?'连接暂不可用':'正在连接'}</span>
    <span className={'corpus-status '+(corpus?.status==='live'?'online':'')}>{corpus?.status==='live'?'语料实时':corpus?.status==='offline'?'语料源离线':'语料接入中'}</span>
    <button type="button" className="topic-settings-button" aria-label="详情设置" title="详情设置" aria-haspopup="dialog" onClick={()=>settingsDialog.current.showModal()}><Settings size={17} strokeWidth={tuning.iconStroke}/></button>
    <button className="icon-button" aria-label="关于观潮" onClick={onAbout}><Info size={tuning.iconInfo} strokeWidth={tuning.iconStroke}/></button>
   </div>
  </header>
  <dialog ref={settingsDialog} className="topic-settings" aria-labelledby="topic-settings-title">
   <header>
    <h2 id="topic-settings-title">详情设置</h2>
    <form method="dialog"><button type="submit" className="topic-settings-button" aria-label="关闭详情设置"><X size={17} strokeWidth={tuning.iconStroke}/></button></form>
   </header>
   <label>
    <span>历史版本</span>
    <select value={revisionMode} onChange={event=>onTuning('historyRevisionMode',event.target.value)}>
     <option value="latest">最新修订</option>
     <option value="original">原发布</option>
    </select>
   </label>
  </dialog>
  <div className="page-content topic-content">
   <TopicStage key={JSON.stringify([heatData.source?.streamId,heatData.contentEpoch,canRead])} canRead={canRead} live={player.mode==='live'} face={face} onFace={setFace} topic={topic} time={heldContentTime??stageTime} heat={heat} corpus={corpus} reduced={reduced} tuning={tuning} onTuning={onTuning} revisionMode={revisionMode}/>
   <section className={events.length?'topic-chart has-milestones':'topic-chart'}>
    <div className="topic-chart-head">
     <h2>{face==='emotion'?'情绪热度':'话题热度'}</h2>
     <div className="chart-tools"><time className="playhead-time">{formatDateTime(time)}</time><PlaybackControls player={player} onToggle={onLive} iconSize={tuning.iconRadio} strokeWidth={tuning.iconStroke}/></div>
    </div>
    <div className="chart-box"><Timeline key={revisionMode} topics={morphTopics} topicId={from?undefined:topic.id} detailFace={face} milestoneTopic={topic} heatRevision={heatRevision} revisionMode={revisionMode} time={time} end={end} span={span} empty={time<topic.bornAt} onSeek={interactive?onSeek:()=>{}} onPan={interactive?onPan:()=>{}} onZoom={interactive?onZoom:()=>{}} events={events} wheelZoom seriesOpacity={seriesOpacity} onEventHover={setHoverEvent} onEventClick={selectEvent} onInteractionChange={active=>{if(active&&player.isReplay)player.pause();setHeldContentTime(active?stageTime:null);}} pinnedEventId={pinnedEvent?.id} focusTopic={from?topic.id:null} focus={focus} focusStroke={tuning.focusStroke}/></div>
    <ViewportBar oldest={oldest} edge={edge} end={detail.end} span={detail.span} onPan={interactive?onPan:undefined}/>
    {eventCard&&<div className="event-card" role="dialog" aria-label="事件详情">
     <div className="event-card-head"><span className="event-tag">{eventCard.kind}</span><time>{formatDateTime(eventCard.time)}</time><button aria-label="关闭事件卡片" onClick={()=>{setPinnedEvent(null);setHoverEvent(null);}}>×</button></div>
     <h3>{eventCard.title}</h3><p>{eventCard.body}</p>
    </div>}
   </section>
  </div>
 </main>;
}

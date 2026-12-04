import React,{useId,useMemo,useRef,useState,useEffect} from 'react';
import {area,curveLinear} from 'd3';
import {Bell,Bookmark,FileCheck2,Megaphone,MessageSquare,Receipt,RotateCcw,ShieldCheck,Zap} from 'lucide-react';
import {formatClock,formatDateTime,formatAxis,number,useHeatHistory} from './live';
import {EMOTION_GROUPS,groupEmotions} from '../shared/dutir';
import {placeMilestones} from './timeline-milestones';
import {useSize} from './useSize';
import {radiusFor,leaderLabels,smoothLabelOffsets,cardMeetPoint,bubbleMeetPoint,zoomAt,fitCamera} from './bubble-world';
import {useBubbleFusions} from './bubble-effects';
import {FUSION_DESIGNS,fusionFrame,fusionOutline} from './bubble-fusion';
import {useBubbleLayout} from './useBubbleLayout';
import {bubbleFlightX,bubbleVisibleFraction} from './overview-bubbles';

export function BubbleMap({topics,values,admissions,time,onOpen,cameraScope='',live=false,scrubbing=false,reduced=false,departingId=null}){
 const [ref,{width:w,height:h}]=useSize(),[camera,setCamera]=useState({x:0,y:0,k:.55});
 const gesture=useRef(new Map()),drag=useRef(null),wheel=useRef(null),labelMemory=useRef(new Map()),labelSmooth=useRef(new Map()),labelClock=useRef(0);
 const admissionTimes=new Map(admissions.map(({id,at})=>[id,at]));
 const items=topics.map(q=>{
  const heat=values[q.id]?.heat??0;
  return {...q,r:radiusFor(heat*bubbleVisibleFraction(heat,time,admissionTimes.get(q.id)))};
 });
 const {nodes,epoch,flights}=useBubbleLayout(items,{width:w,height:h,scale:camera.k,time,scrubbing,scope:cameraScope,reduced,live,admissions});
 const manualCamera=useRef(false),lastFit=useRef(null);
 const sceneSize=Math.hypot(...nodes.map(node=>node.r));
 const laidOut=nodes.map(n=>({...n,x:n.x*camera.k+camera.x,y:n.y*camera.k+camera.y,r:n.r*camera.k}));
 const screenNodes=laidOut.map(n=>{
  const flight=flights.get(n.id);
  return flight?{...n,x:bubbleFlightX(n.x,n.r,w,flight.progress,flight.side)}:n;
 });
 const steadyNodes=screenNodes.filter(n=>!n.retiring&&!flights.has(n.id));
 const fusions=useBubbleFusions({topics,values,time,scope:cameraScope,nodes:steadyNodes,width:w,height:h,
  enabled:live&&!scrubbing&&!reduced&&!departingId});
 const edgeMargin=8;
 const nearEdge=laidOut.some(({x,y,r})=>x-r<edgeMargin||y-r<edgeMargin||x+r>w-edgeMargin||y+r>h-edgeMargin);
 const viewAll=()=>{
  manualCamera.current=false;
  lastFit.current={sceneSize,scope:cameraScope,epoch,w,h};
  setCamera(fitCamera(nodes,w,h));
 };
 useEffect(()=>{
  if(scrubbing||w<2||h<2||sceneSize===0)return;
  const previous=lastFit.current;
  if(!previous||previous.scope!==cameraScope){viewAll();return;}
  if(manualCamera.current)return;
  const ratio=sceneSize/previous.sceneSize;
  if(nearEdge||previous.epoch!==epoch||previous.w!==w||previous.h!==h||ratio>1.55||ratio<.65)viewAll();
 },[w,h,epoch,cameraScope,sceneSize,scrubbing,nearEdge]);
 const targets=leaderLabels(steadyNodes,w,h,labelMemory.current);labelMemory.current=new Map(targets.map(l=>[l.id,l]));
 const now=performance.now(),dt=Math.min(.1,Math.max(0,(now-(labelClock.current||now))/1000));labelClock.current=now;
 const smooth=reduced?new Map(targets.map(l=>[l.id,l])):smoothLabelOffsets(labelSmooth.current,targets,dt);labelSmooth.current=smooth;
 const nodesById=new Map(steadyNodes.map(n=>[n.id,n])),labels=[];
 for(const item of smooth.values()){
  const n=nodesById.get(item.id);if(!n)continue;
  const x=Math.max(10,Math.min(w-item.width-10,n.x+item.offsetX)),y=Math.max(10,Math.min(h-item.height-10,n.y+item.offsetY));
  const card={x,y,width:item.width,height:item.height},end=cardMeetPoint(n,card),start=bubbleMeetPoint(n,end);
  labels.push({...item,x,y,start,end});
 }
 const labeled=new Set(labels.map(l=>l.id));
 const local=e=>{const b=ref.current.getBoundingClientRect();return {x:e.clientX-b.left,y:e.clientY-b.top};};
 wheel.current=e=>{e.preventDefault();manualCamera.current=true;const p=local(e);setCamera(c=>zoomAt(c,p,Math.exp(-e.deltaY*.002)));};
 useEffect(()=>{const el=ref.current,handler=e=>wheel.current(e);el.addEventListener('wheel',handler,{passive:false});return()=>el.removeEventListener('wheel',handler);},[]);
 const down=e=>{if(e.button!==0)return;const p=local(e);gesture.current.set(e.pointerId,p);e.currentTarget.setPointerCapture(e.pointerId);drag.current={...p,camera,moved:false,pinch:gesture.current.size>1};};
 const move=e=>{const old=gesture.current.get(e.pointerId);if(!old)return;const p=local(e);gesture.current.set(e.pointerId,p);const points=[...gesture.current.values()];if(points.length===2){const other=points.find(v=>v!==p),before=Math.hypot(old.x-other.x,old.y-other.y),after=Math.hypot(p.x-other.x,p.y-other.y);manualCamera.current=true;setCamera(c=>zoomAt(c,{x:(p.x+other.x)/2,y:(p.y+other.y)/2},after/Math.max(1,before)));drag.current.moved=true;drag.current.pinch=true;return;}const d=drag.current;if(!d)return;const dx=p.x-d.x,dy=p.y-d.y;if(Math.hypot(dx,dy)>4)d.moved=true;if(d.moved&&!d.pinch){manualCamera.current=true;setCamera({...d.camera,x:d.camera.x+dx,y:d.camera.y+dy});}};
 const up=e=>{const d=drag.current,p=local(e);gesture.current.delete(e.pointerId);if(d&&!d.moved&&!d.pinch){const hit=screenNodes.slice().reverse().find(n=>!n.retiring&&Math.hypot(p.x-n.x,p.y-n.y)<=Math.max(n.r,8));if(hit)onOpen(hit.id,sourceFor(hit.id));}if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);if(!gesture.current.size)drag.current=null;};
 const zoom=f=>{manualCamera.current=true;setCamera(c=>zoomAt(c,{x:w/2,y:h/2},f));};
 const sourceFor=id=>{const n=screenNodes.find(n=>n.id===id);return n?{x:n.x-n.r,y:n.y-n.r,w:n.r*2,h:n.r*2}:null;};
 return <div className="bubble-canvas" ref={ref}>
 <svg width={w} height={h} role="group" aria-label="可缩放的话题热度画布" data-camera-scale={camera.k} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={()=>{gesture.current.clear();drag.current=null;}} style={{touchAction:'none',cursor:drag.current?'grabbing':'grab'}}>
 <g>{screenNodes.map(q=>{
 const v=values[q.id]?.heat||0,r=q.r,screenR=r,name=q.title.split(' · ')[0];
 const font=Math.min(20,Math.max(12,screenR*.25)),lineLength=Math.max(3,Math.floor(screenR*1.55/font)),balancedLength=Math.ceil(name.length/Math.ceil(name.length/lineLength)),lines=name.match(new RegExp(`.{1,${balancedLength}}`,'g'))||[name];
 const inside=!q.retiring&&!labeled.has(q.id)&&screenR>=36;
 const motion=!q.retiring&&!flights.has(q.id)?fusions?.get(q.id):null;
 const shape=motion?fusionFrame(now-motion.started,FUSION_DESIGNS.spread,{...motion,host:r,keepHost:true}):null;
 return <g key={q.id} data-topic-id={q.id} className={departingId&&q.id!==departingId?'departing-bubble':''} transform={`translate(${q.x} ${q.y})`}>
 <g className="topic-bubble" role={q.retiring?undefined:'button'} tabIndex={q.retiring?undefined:0} aria-hidden={q.retiring||undefined} aria-label={`${q.title}，热度 ${number(v)}，查看详情`} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onOpen(q.id,sourceFor(q.id));}}}>
 {shape&&shape.phase!=='settled'&&<path data-fusion-phase={shape.phase} d={fusionOutline(shape,false)} transform={`rotate(${shape.angle*180/Math.PI})`} fill={q.color} pointerEvents="none" aria-hidden="true"/>}
 <circle r={r} fill={q.color} data-heat={v} data-radius={r/camera.k}/><circle r={Math.max(r,8)} fill="transparent" stroke="none"/>
 {inside&&<><text textAnchor="middle" fontSize={font} fill="#fff" fontWeight="600">{lines.map((line,i)=><tspan key={i} x="0" y={(i-(lines.length-1)/2)*font*1.25}>{line}</tspan>)}</text>{screenR>52&&<text textAnchor="middle" y={lines.length*font*.625+16} fontSize={11} fill="#ffffffd9">{number(v)}</text>}</>}
 <title>{q.title} · {Math.round(v).toLocaleString()}</title></g></g>;
 })}</g>
 {labels.map(l=><g key={l.id} className={'bubble-callout '+(departingId&&l.id!==departingId?'departing-callout':'')} data-label-topic={l.id}>
 <line className="bubble-leader" x1={l.start.x} y1={l.start.y} x2={l.end.x} y2={l.end.y} stroke={l.color} strokeWidth="1.2"/>
 <g className="bubble-label" role="button" tabIndex="0" aria-label={'查看'+l.title} onPointerDown={e=>e.stopPropagation()} onPointerUp={e=>e.stopPropagation()} onClick={()=>onOpen(l.id,{x:l.x,y:l.y,w:l.width,h:l.height})} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onOpen(l.id,{x:l.x,y:l.y,w:l.width,h:l.height});}}}>
 <rect className="bookmark-card" x={l.x} y={l.y} width={l.width} height={l.height} rx="8"/>
 <path d={l.compact?`M${l.x+5},${l.y} h5 v10 l-2.5,-2 l-2.5,2 Z`:`M${l.x+12},${l.y} h9 v18 l-4.5,-3 l-4.5,3 Z`} fill={l.color}/>
 <text x={l.x+(l.compact?15:31)} y={l.y+(l.compact?(l.lines.length===1?15:13):l.lines.length===1?23:20)} fontSize={l.compact?11:12} fontWeight="500" fill="#385465">{l.lines.map((line,i)=><tspan key={i} x={l.x+(l.compact?15:31)} dy={i?(l.compact?13:17):0}>{line}</tspan>)}</text><title>{l.title}</title></g></g>)}
 </svg>
 {!nodes.length&&<div className="bubble-empty">这一时刻暂无匹配话题</div>}
 <div className="canvas-controls"><button aria-label="缩小气泡画布" onClick={()=>zoom(1/1.4)}>−</button><span>{Math.round(camera.k*100)}%</span><button aria-label="放大气泡画布" onClick={()=>zoom(1.4)}>+</button><button onClick={viewAll}>查看全貌</button><button aria-label="重置气泡比例尺" onClick={()=>{manualCamera.current=true;setCamera({k:1,x:w/2,y:h/2});}}>1:1</button></div>
 </div>;
}
const MILESTONE_STYLE={
 '爆料':[Zap,'#b55543'],
 '回应':[MessageSquare,'#46708e'],
 '证据':[FileCheck2,'#75648e'],
 '更正':[RotateCcw,'#996724'],
 '通报':[ShieldCheck,'#2f7273'],
 '预警':[Bell,'#a76b26'],
 '公告':[Megaphone,'#46708e'],
 '退款':[Receipt,'#508166'],
 '反馈':[MessageSquare,'#75648e'],
 '补偿':[Receipt,'#508166']
};
const milestoneStyle=kind=>Object.hasOwn(MILESTONE_STYLE,kind)?MILESTONE_STYLE[kind]:[Bookmark,'#52758a'];
const MILESTONE_TRACK=92;
const milestoneTop=lane=>45-lane*42;

export function Timeline({topics,topicId,heatRevision,revisionMode='latest',time,end,span,onSeek,onPan,onZoom,events=[],empty=false,wheelZoom=false,onInteractionChange,onPreview,seriesOpacity=null,onEventHover=null,onEventClick=null,pinnedEventId=null,detailFace='cloud',milestoneTopic=null,focusTopic=null,focus=0,focusStroke=1.4}){
 const [ref,{width:w,height:h}]=useSize(),clip=useId(),[probe,setProbe]=useState(null),drag=useRef(null),wheelRef=useRef(null);
 const trackY=MILESTONE_TRACK;
 const left=58,right=20,top=milestoneTopic&&events.length?104:14,bottom=31,pw=Math.max(20,w-left-right),ph=Math.max(50,h-top-bottom);
 const start=end-span;
 const chartPoints=Math.max(100,Math.ceil(pw/3));
 const request=w&&span>0?{from:Math.floor(start),to:Math.ceil(end),points:onPreview?2000:chartPoints,...(topicId?{topicId}:{}),...(revisionMode==='original'?{revision:revisionMode}:{})}:null;
 const {result:history,error}=useHeatHistory(request,{revision:heatRevision,endpoint:topicId?'/api/heat/series':onPreview?'/api/heat/preview':undefined});
 useEffect(()=>{if(history)onPreview?.(history);},[history,onPreview]);
 const geometry=useMemo(()=>{
  // The overview response may still be visible while the first detail request loads.
  const split=topicId&&history?.topicId===topicId;
  const sections=split?[...history.segments].sort((a,b)=>a.times[0]-b.times[0]):history?.segments??(history?[history]:[]);
  const opinion=split&&detailFace==='opinion',emotion=split&&detailFace==='emotion';
  const series=opinion?topics[0].clusters:emotion?EMOTION_GROUPS:topics;
  const samples=empty?[]:sections.flatMap((section,segment)=>{
   const limit=section.times.length-1;
   const stride=onPreview?Math.max(1,Math.ceil(limit/chartPoints)):1;
   const sample=i=>{
    if(!split){
     const amounts=series.map(({id})=>(section.series[id]?.[i]??0)*(seriesOpacity?.[id]??1));
     return {time:section.times[i],segment,amounts};
    }
    const opinionHeat=section.heat[i];
    const topicTotal=opinionHeat.reduce((sum,value)=>sum+value,0);
    let amounts=[topicTotal];
    if(opinion)amounts=opinionHeat;
    if(emotion)amounts=groupEmotions(section.emotions?.[i]).map(item=>item.value);
    return {time:section.times[i],segment,amounts};
   };
   const rows=[];
   for(let i=0;i<limit;i+=stride)rows.push(sample(i));
   if(limit>=0)rows.push(sample(limit));
   return rows;
  });
  const peak=samples.reduce((max,sample)=>Math.max(max,sample.amounts.reduce((sum,value)=>sum+value,0)),0);
  const raw=Math.max(1,peak*1.08),power=10**Math.floor(Math.log10(raw)),ymax=Math.ceil(raw/power*2)/2*power;
  const y=v=>top+ph-v/ymax*ph,points=series.map(()=>[]);
  let previousSegment=samples[0]?.segment;
  for(const sample of samples){
   if(sample.segment!==previousSegment)for(const line of points)line.push(null);
   previousSegment=sample.segment;
   let base=0;
   sample.amounts.forEach((value,index)=>{
    points[index].push({time:sample.time,lo:base,hi:base+value});
    base+=value;
   });
  }
  const shape=area().defined(Boolean).x(p=>left+(p.time-start)/span*pw).y0(p=>y(p.lo)).y1(p=>y(p.hi)).curve(curveLinear);
  return {ymax,samples,series,paths:points.map(p=>shape(p))};
 },[topicId,detailFace,topics,start,end,span,pw,ph,left,empty,history,seriesOpacity,onPreview,chartPoints]);
 const {ymax,series}=geometry,x=t=>left+(t-(end-span))/span*pw,y=v=>top+ph-v/ymax*ph;
 const point=(clientX,clientY)=>{const rect=ref.current.getBoundingClientRect(),px=Math.max(left,Math.min(left+pw,clientX-rect.left)),py=clientY-rect.top;return {px,py,t:end-span+(px-left)/pw*span};};
 const hit=p=>{
  const samples=geometry.samples;
  const index=samples.findIndex(sample=>sample.time>=p.t);
  if(index<0||p.t<samples[0].time)return {...p,index:-1};
  const b=samples[index],a=p.t===b.time?b:samples[Math.max(0,index-1)];
  if(a.segment!==b.segment)return {...p,index:-1};
  const fraction=a.time===b.time?0:(p.t-a.time)/(b.time-a.time);
  const values=a.amounts.map((v,i)=>v+(b.amounts[i]-v)*fraction);
  let base=0,layer=-1;
  values.forEach((value,i)=>{
   if(value>0&&p.py>=y(base+value)&&p.py<=y(base))layer=i;
   base+=value;
  });
  const sample=history.average?(fraction<.5?a:b):(p.t===b.time?b:a);
  return {...p,index:layer,values:sample.amounts,labelTime:sample.time};
 };
 wheelRef.current=e=>{
  const unit=e.deltaMode===1?16:e.deltaMode===2?pw:1,dx=e.deltaX*unit,dy=e.deltaY*unit;
  if(onZoom&&(e.ctrlKey||e.metaKey||(wheelZoom&&!e.shiftKey&&Math.abs(dx)<=Math.abs(dy)))){
   e.preventDefault();
   const {px}=point(e.clientX,e.clientY);
   onZoom(Math.exp(Math.max(-2,Math.min(2,dy*.003))),(px-left)/pw);
  }else if(dx||(e.shiftKey&&dy)){
   e.preventDefault();
   onPan?.(end+(dx||dy)/pw*span);
  }
 };
 useEffect(()=>{const el=ref.current,handler=e=>wheelRef.current(e);el.addEventListener('wheel',handler,{passive:false});return()=>el.removeEventListener('wheel',handler);},[]);
 const down=e=>{if(e.button!==0)return;onInteractionChange?.(true);const p=point(e.clientX,e.clientY);drag.current={x:p.px,end,pan:e.shiftKey||e.altKey};e.currentTarget.setPointerCapture(e.pointerId);if(!drag.current.pan)onSeek(p.t);};
 const move=e=>{const p=point(e.clientX,e.clientY),d=drag.current;if(d){if(d.pan)onPan(d.end-(p.px-d.x)/pw*span);else onSeek(p.t);}setProbe({px:p.px,py:p.py});};
 const up=e=>{drag.current=null;onInteractionChange?.(false);if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);};
 const hover=probe?hit({...probe,t:end-span+(probe.px-left)/pw*span}):null,hoverSeries=series[hover?.index];
 const ticks=Math.max(2,Math.floor(pw/140));
 const milestones=events.filter(event=>event.time>=start&&event.time<=end).sort((a,b)=>a.time-b.time);
 const markers=placeMilestones(milestones,x,left,left+pw);
 const selectMilestone=event=>{onSeek?.(event.time);onEventClick?.(event);};
 return <div ref={ref} className="timeline" onPointerLeave={()=>!drag.current&&setProbe(null)}>
 <svg width={w} height={h} role="slider" tabIndex="0" aria-valuemin={end-span} aria-valuemax={end} aria-valuenow={Math.max(end-span,Math.min(end,time))} aria-valuetext={formatDateTime(time)} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();const delta=(e.key==='ArrowLeft'?-1:1)*span/100;e.shiftKey?onPan(end+delta*10):onSeek(Math.max(end-span,Math.min(end,time+delta)));}}} data-time-start={end-span} data-time-end={end} aria-label="话题热度时间图" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={()=>{drag.current=null;setProbe(null);onInteractionChange?.(false);}} style={{cursor:'crosshair',touchAction:'none'}}>
 <defs><clipPath id={clip}><rect x={left} y={top} width={pw} height={ph}/></clipPath></defs>
 {[0,.5,1].map(n=><g key={n}><line x1={left} x2={w-right} y1={y(ymax*n)} y2={y(ymax*n)} stroke="#e2e9ed" strokeDasharray="3 5"/><text x={left-9} y={y(ymax*n)+4} textAnchor="end" className="axis-text">{number(ymax*n)}</text></g>)}
 <g clipPath={`url(#${clip})`}><g>{geometry.paths.map((path,j)=>{
  const layer=series[j],alpha=seriesOpacity?.[layer.id]??1;
  const outline=focusTopic===layer.id?.45+focusStroke*focus:.45;
  return <path key={layer.id} data-area-layer={layer.title} data-area-topic={topicId??layer.id} d={path} fill={layer.color} opacity={.88*alpha} stroke="white" strokeWidth={outline}/>;
 })}</g>
 {markers.map(({event,anchor})=><line key={event.id} data-milestone-guide={event.id}
  x1={anchor} x2={anchor} y1={top} y2={top+ph} stroke="#52758a"
  strokeOpacity={pinnedEventId===event.id ? .74 : .38} strokeDasharray="3 5"/>)}
 <line x1={x(time)} x2={x(time)} y1={top} y2={top+ph} stroke="#294f61" strokeWidth="1.8"/>
 {hover&&<line x1={hover.px} x2={hover.px} y1={top} y2={top+ph} stroke="#486b7c" strokeDasharray="3 4"/>}</g>
 <line x1={left} x2={w-right} y1={top+ph} y2={top+ph} stroke="#b9cbd3"/>
 {time>=end-span&&time<=end&&<circle cx={x(time)} cy={top+ph} r="5" fill="#365e70" stroke="white" strokeWidth="2"/>}
 {Array.from({length:ticks+1},(_,j)=><text key={j} x={left+j*pw/ticks} y={h-7} textAnchor={j===0?'start':j===ticks?'end':'middle'} className="axis-text">{formatAxis(end-span+j*span/ticks,span)}</text>)}
 {milestoneTopic&&markers.length>0&&<g aria-hidden="true">
  <line x1={left} x2={left+pw} y1={trackY} y2={trackY} stroke="#9cb5c3" strokeWidth="1.5"/>
  {markers.map(({event,anchor,labelLeft,lane,width})=>{
   const active=pinnedEventId===event.id;
   const endX=Math.max(labelLeft+18,Math.min(labelLeft+width-18,anchor));
   const [,color]=milestoneStyle(event.kind);
   return <g key={event.id}>
    <line x1={anchor} x2={anchor} y1={trackY} y2={top} stroke="#678796" strokeDasharray="3 5"/>
    {lane>=0&&<path d={`M${anchor} ${trackY} L${endX} ${milestoneTop(lane)+37}`} stroke={color} strokeOpacity=".65" strokeWidth="1.4" fill="none"/>}
    <circle data-milestone-anchor={event.id} cx={anchor} cy={trackY} r={active?7:5.7} fill={color} stroke="#fff" strokeWidth="2"/>
   </g>;
  })}
 </g>}
 </svg>
 {markers.map(({event,anchor,labelLeft,lane,width})=>{
  const [Icon,color]=milestoneStyle(event.kind);
  const style={...(lane<0?{left:anchor-9,top:trackY-9}:{left:labelLeft,top:milestoneTop(lane),width}),'--event-color':color};
  return <button type="button" key={event.id}
  className={'milestone-button'+(lane<0?' milestone-dot':'')}
  style={style}
  aria-label={formatDateTime(event.time)+' '+event.title} aria-pressed={pinnedEventId===event.id}
  title={event.title+' · '+formatDateTime(event.time)} onClick={()=>selectMilestone(event)}
  onPointerEnter={()=>onEventHover?.(event)} onPointerLeave={()=>onEventHover?.(null)}
  onFocus={()=>onEventHover?.(event)} onBlur={()=>onEventHover?.(null)}>
  {lane>=0&&<><i className="milestone-icon"><Icon size={15} aria-hidden="true"/></i><span>{event.title}</span><time>{formatClock(event.time).slice(0,5)}</time></>}
 </button>;})}
 {empty&&<div className="chart-empty">话题尚未开始</div>}
 {!empty&&request&&!history&&!error&&<div className="chart-empty" role="status">正在读取历史热度</div>}
 {!empty&&error&&<div className="chart-empty">热度历史暂不可用</div>}
 {hoverSeries&&<div className="chart-tooltip" style={{left:Math.max(6,Math.min(w-224,hover.px+14)),top:Math.max(4,Math.min(h-92,hover.py-70))}}><time>{span<=300000?formatClock(hover.labelTime):formatDateTime(hover.labelTime)}</time><strong><i style={{background:hoverSeries.color}}/>{hoverSeries.title}</strong><span>{number(hover.values[hover.index])} {history.average?'区间平均热度':'热度'}</span></div>}
 </div>;
}

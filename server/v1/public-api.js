// Public API for the v1 Node entry (V1-05). Responses carry the v1 fields from
// V1-CONTRACT.md and the legacy fields the existing overview/detail UI reads, so
// the browser binds to one same-origin source without a second data path.

import {
 emptyFrame,
 legacyDiscussion,
 legacyHeatPoint,
 legacyTopic,
 legacyTree,
 legacyValueMap,
 legacyWords
} from '../../src/v1-adapter.js';
import {createOverviewPreview} from './overview-preview.js';
import {overviewTopicColor} from '../../shared/overview.js';

const DAY=86400000;
const FRAME_WINDOW=7*DAY;
const HISTORY_STEP=3600000;

export function createPublicApi({ingest,store,content,config={},log=()=>{}}){
 let liveCache=null;

 const platformSnapshot=()=>ingest.snapshot();
 const topics=()=>platformSnapshot()?.topics??[];
 const status=()=>ingest.status();
 const edge=()=>status().confirmedThrough??(config.kind==='demo'?platformSnapshot()?.confirmedThrough:null)??null;
 const sourceId=()=>platformSnapshot()?.sourceId??status().sourceId??null;
 const streamId=()=>platformSnapshot()?.streamId??status().streamId??null;
 const contentEpoch=()=>content.status().contentEpoch;
 const historyRevision=()=>status().revision??0;
 const overview=createOverviewPreview({store,status,topics,log});

 function topicById(topicId){
  const topic=topics().find(item=>item.topicId===topicId);
  if(!topic)throw Object.assign(new Error('topic_not_found'),{status:404,code:'topic_not_found'});
  return topic;
 }

 function sourceMeta(){
  return {
   id:sourceId(),
   kind:config.kind??'platform',
   streamId:streamId()
  };
 }

 async function latestPoints(list,at){
  const points=new Map();
  for(const topic of list){
   try{points.set(topic.topicId,await store.readPoint({topicId:topic.topicId,at,revision:'latest'}));}
   catch(error){log('[v1-api] point '+topic.topicId+': '+error.message);}
  }
  return points;
 }

 function heatStateFrom(points,at,list,current,source){
  const values={},counts={},emotions={},topicHeat={};
  for(const topic of list){
   const point=points.get(topic.topicId);
   if(!point?.available)continue;
   const mapped=legacyHeatPoint(point,topic);
   values[topic.topicId]=mapped.values;
   counts[topic.topicId]=mapped.counts;
   emotions[topic.topicId]=point.emotion??{};
   topicHeat[topic.topicId]=point.heat;
  }
  return {
   time:at,
   through:at,
   values,
   counts,
   emotions,
   topicHeat,
   revision:current.revision??0,
   historyRevision:current.revision??0,
   heatScale:30,
   coverage:current.coverage,
   source,
   status:current.mode==='live'?'live':current.mode==='offline'?'offline':current.mode==='error'?'error':'connecting'
  };
 }

 function liveFrame(heatState){
  const {time,values,counts,emotions}=heatState;
  const frame=emptyFrame(time,time);
  for(const [topicId,heat] of Object.entries(values)){
   const publications=counts[topicId];
   frame.values[topicId]={views:0,counts:{m5:heat,h1:heat},raw:{m5:publications,h1:publications},emotions:emotions[topicId]};
  }
  return frame;
 }

 function mapped(series,index){
  const output={};
  for(const [viewpoint,values] of Object.entries(series??{}))output[viewpoint]=values[index]??0;
  return output;
 }

 function latestView(){
  const current=status(),upstream=platformSnapshot(),epoch=contentEpoch();
  const signature=JSON.stringify([current.mode,current.confirmedThrough,current.revision,current.streamId,epoch]);
  if(liveCache&&(liveCache.pending||(liveCache.signature===signature&&liveCache.upstream===upstream)))return liveCache.promise;
  const entry={signature,upstream,pending:true};
  liveCache=entry;
  entry.promise=(async()=>{
   const through=edge();
   const demoStart=config.kind==='demo'?upstream?.simulatedAt:null;
   const at=through??demoStart??Date.now();
   const admissions=current.confirmedThrough==null?[]:await store.readOverviewAdmissions({at:current.confirmedThrough});
   const colors=new Map(admissions.map(({id},index)=>[id,overviewTopicColor(index)]));
   const list=topics().map((topic,index)=>{
    const entry=legacyTopic(topic,index,at);
    return {...entry,color:colors.get(entry.id)??entry.color};
   });
   const source=sourceMeta();
   const points=through===null?new Map():await latestPoints(list,at);
   const heatState=heatStateFrom(points,at,list,current,source);
   heatState.admissions=admissions;
   heatState.milestones=through===null?[]:topics().flatMap(topic=>(topic.milestones??[])
    .filter(event=>event.time<=through&&event.time>=through-FRAME_WINDOW)
    .map(event=>({...event,id:topic.topicId+':'+event.id,topicId:topic.topicId})))
    .sort((a,b)=>a.time-b.time);
   const earliest=current.coverage?.segments.find(segment=>segment.from<=at&&(segment.to===null||segment.to>=segment.from))?.from;
   const retentionStart=Math.max(at-FRAME_WINDOW,earliest??at);
   return {signature,heatState,frames:[liveFrame(heatState)],topics:list,retentionStart,current,contentEpoch:epoch};
  })().catch(error=>{liveCache=null;throw error;}).finally(()=>{entry.pending=false;});
  return entry.promise;
 }

 async function snapshot(){
  const {signature,heatState,frames,topics,retentionStart,current,contentEpoch}=await latestView();
  return {
   serverTime:Date.now(),
   step:5000,
   retention:FRAME_WINDOW,
   retentionStart,
   model:'platform-v1',
   topics,
   frames,
   events:heatState.milestones,
   heatState,
   heatVersion:signature,
   corpus:{state:current.mode==='live'?'live':'offline',status:current.mode,source:'platform'},
   source:heatState.source,
   streamSeq:frames[0].seq,
   confirmedThrough:current.confirmedThrough,
   coverage:current.coverage,
   historyRevision:current.revision??0,
   contentEpoch
  };
 }

 async function heatHistory(params={}){
  const list=topics();
  const selected=params.topicId?list.filter(topic=>topic.topicId===params.topicId):list;
  const revision=params.revision??'latest';
  if(params.at!==undefined){
   const at=Math.floor(Number(params.at)||0);
   if(!selected.length)return {available:false,reason:'no_topics',time:at,through:edge(),values:{},counts:{},emotions:{},coverage:status().coverage,heatScale:30,source:sourceMeta()};
   const points=new Map();
   let available=false,reason=null,coverage=null;
   for(const topic of selected){
    const point=await store.readPoint({topicId:topic.topicId,at,revision});
    if(point.available)available=true;
    else reason=reason??point.reason;
    coverage=point.coverage??coverage;
    points.set(topic.topicId,point);
   }
   const values={},counts={},emotions={},topicHeat={};
   for(const topic of selected){
    const point=points.get(topic.topicId);
    if(!point?.available)continue;
    const mappedPoint=legacyHeatPoint(point,topic);
    values[topic.topicId]=mappedPoint.values;
    counts[topic.topicId]=mappedPoint.counts;
    emotions[topic.topicId]=point.emotion??{};
    topicHeat[topic.topicId]=point.heat;
   }
   return {
    available,
    reason,
    time:at,
    through:edge(),
    values,
    counts,
    emotions,
    topicHeat,
    revision,
    historyRevision:historyRevision(),
    coverage:coverage??status().coverage,
    heatScale:30,
    source:sourceMeta()
   };
  }
  const from=Math.max((edge()??0)-FRAME_WINDOW,Number(params.from)||0);
  const to=Math.min(Number(params.to)||(edge()??0),edge()??0);
  const points=Math.max(2,Math.min(800,Number(params.points)||320));
  const step=Math.max(60000,Math.ceil((to-from)/points/60000)*60000);
  const coverage=status().coverage;
  const segments=[];
  for(const segment of coverage?.segments??[]){
   const start=Math.max(from,segment.from),end=Math.min(to,segment.to??to);
   if(start>end)continue;
   const series={};
   let times=[];
   for(const topic of selected){
    const range=await store.readRange({topicId:topic.topicId,from:start,to:end,step,revision,segmentId:segment.segmentId});
    if(!range.available)continue;
    series[topic.topicId]=range.series;
    times=range.times;
   }
   if(times.length)segments.push({segmentId:segment.segmentId,times,series});
  }
  const times=segments.flatMap(segment=>segment.times);
  const series=Object.fromEntries(selected.map(topic=>[
   topic.topicId,segments.flatMap(segment=>segment.series[topic.topicId]??segment.times.map(()=>0))
  ]));
  return {
   available:segments.length>0,
   from,
   to,
   times,
   series,
   segments,
   average:step>60000,
   revision,
   historyRevision:historyRevision(),
   coverage,
   heatScale:30,
   source:sourceMeta()
  };
 }

 async function heatSeries(params={}){
  const topic=topicById(params.topicId);
  const through=edge()??0;
  const from=Math.max(topic.bornAt??0,through-FRAME_WINDOW,Number(params.from)||0);
  const to=Math.min(Number(params.to)||through,through);
  const points=Math.max(2,Math.min(4000,Number(params.points)||3600));
  const step=Math.max(5000,Math.ceil((to-from)/(points-1)/5000)*5000);
  const revision=params.revision??'latest',coverage=status().coverage;
  const segments=[];
  for(const segment of coverage?.segments??[]){
   const start=Math.max(from,segment.from),end=Math.min(to,segment.to??through);
   if(start>end)continue;
   const range=await store.readFrames({topicId:topic.topicId,from:start,to:end,step,revision,segmentId:segment.segmentId,includeEmotions:true});
   if(!range.available)continue;
   const heat=[],counts=[];
   for(let i=0;i<range.times.length;i++){
    heat.push(legacyValueMap(topic,mapped(range.heat,i)));
    counts.push(legacyValueMap(topic,mapped(range.publications,i)));
   }
   segments.push({times:range.times,heat,counts,emotions:range.emotions});
  }
  // At a shared boundary the newer segment is the one used by point reads.
  segments.reverse();
  return {topicId:topic.topicId,segments,through,revision,coverage,heatScale:30};
 }

 async function heatPreview(params){
  const through=status().confirmedThrough;
  const to=Math.min(through??0,Number(params.to)||through||0);
  const from=Math.max(to-FRAME_WINDOW,Number(params.from)||0);
  const points=Math.max(2,Math.min(2000,Math.floor(Number(params.points)||1200)));
  const result=through!==null&&from<=to?await overview.read({from,to,points}):{from,to,segments:[],historyRevision:historyRevision()};
  return {...result,source:sourceMeta()};
 }

 async function topicHistory(topicId){
  const topic=topicById(topicId);
  const at=edge()??Date.now();
  const start=Math.max(topic.bornAt??0,at-24*HISTORY_STEP);
  const times=[];
  for(let time=Math.floor(start/HISTORY_STEP)*HISTORY_STEP;time<=at;time+=HISTORY_STEP)times.push(time);
  const rows=[];
  for(const time of times){
   const point=await store.readPoint({topicId,at:time,revision:'latest'});
   if(point.available){
    rows.push({
     time,
     views:0,
     weighted:legacyValueMap(topic,point.viewpoint),
     raw:legacyValueMap(topic,point.viewpointRecent),
     emotions:point.emotion??{},
     coverage:'interactions'
    });
   }else{
    rows.push({time,views:0,weighted:[0,0,0,0,0],raw:[0,0,0,0,0],emotions:{},coverage:'unavailable',reason:point.reason});
   }
  }
  return {topicId,rows,coverage:status().coverage,historyRevision:historyRevision()};
 }

 function legacyQuery(topic,params){
  const opinion=params.opinion;
  const viewpointId=opinion!==undefined&&opinion!==null&&opinion!==''?topic.viewpoints?.[Number(opinion)]?.id:undefined;
  return {
   from:Number(params.from),
   to:Number(params.to),
   limit:params.limit===undefined?20:Number(params.limit),
   sort:params.sort??'hot',
   cursor:params.cursor??undefined,
   viewpointId,
   emotionId:params.emotion!==undefined&&params.emotion!==''?params.emotion:undefined
  };
 }

 async function discussion(topicId,params={}){
  const topic=topicById(topicId);
  const query=legacyQuery(topic,params);
  const response=await content.discussion(topicId,query);
  return legacyDiscussion(response,topic);
 }

 async function words(topicId,params={}){
  const topic=topicById(topicId);
  const query=legacyQuery(topic,{...params,limit:20});
  const response=await content.words(topicId,query,topic);
  return legacyWords(response,topic,Number(params.opinion));
 }

 async function wordTree(topicId,params={}){
  const topic=topicById(topicId);
  const query=legacyQuery(topic,{...params,limit:20});
  const response=await content.wordTree(topicId,{...query,root:params.root});
  return legacyTree(response);
 }

 async function corpusStatus(){
  const statusValue=status();
  let storage=null;
  try{
   const stored=await store.status();
   storage={bytes:stored.bytes,budgetBytes:stored.budgetBytes,degraded:stored.degraded,anchors:stored.anchors,segments:stored.segments};
  }catch{}
  return {
   mode:statusValue.mode,
   source:sourceMeta(),
   connected:statusValue.mode==='live',
   cursor:statusValue.cursor,
   confirmedThrough:statusValue.confirmedThrough,
   coverage:statusValue.coverage,
   historyRevision:statusValue.revision,
   contentEpoch:contentEpoch(),
   pages:statusValue.pages,
   events:statusValue.events,
   lastFrameAt:statusValue.lastFrameAt,
   degraded:statusValue.degraded,
   error:statusValue.error??null,
   delays:{reportedMs:null,processingMs:null},
   storage,
   content:content.status(),
   retention:FRAME_WINDOW
  };
 }

 return {
  snapshot,
  heatHistory,
  heatSeries,
  heatPreview,
  warmOverview:overview.warm,
  topicHistory,
  discussion,
  words,
  wordTree,
  corpusStatus,
  liveUpdate:latestView,
  topics,
  edge,
  status
 };
}

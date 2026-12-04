// Ingestion coordinator for v1 (V1-03). One subscription, one storage commit
// queue. Backfill is page-by-page and only the storage acknowledgement advances
// the persisted cursor; live frames are batched (1000 events or 250 ms) and the
// public state is published after the commit. Generation changes and expired
// demo cursors can replay. Platform subscriptions start at a fresh fence and
// close the existing coverage at its last locally confirmed instant.

import {compareCursor,createStreamState,markWatermarkDelivered,seedStateFromSnapshot} from '../../shared/v1/contract.js';
import {SourceError,sleep} from './transport.js';

class Resync extends Error{
 constructor(code){super(code);this.name='Resync';this.code=code;}
}

export function createIngest({
 source,
 store,
 content=null,
 log=()=>{},
 onStatus=()=>{},
 onCommit=()=>{},
 batchSize=1000,
 batchMs=250,
 replayHistory=true,
 backoff=[1000,2000,4000,8000,16000,30000],
 now=Date.now
}={}){
 let loop=null;
 let stopped=false;
 let abort=null;
 let snapshot=null;
 let state=createStreamState();
 let cursor=null;
 let lastCommit=null;
 let needsNewSegment=false;
 let liveFrom=null;
 let pending=[];
 let flushTimer=null;
 let flushing=null;
 let status={
  mode:'idle',
  sourceId:null,
  streamId:null,
  cursor:null,
  confirmedThrough:null,
  coverage:null,
  revision:0,
  degraded:false,
  error:null,
  pages:0,
  events:0,
  lastFrameAt:null,
  startedAt:null,
  updatedAt:null
 };

 const setStatus=patch=>{
  status={...status,...patch,updatedAt:now()};
  onStatus(status);
 };
 const setMode=(mode,patch={})=>setStatus({mode,...patch});

 function applyDirectoryUpdates(batch){
  const updates=batch.filter(event=>event.type==='topic.upsert');
  if(!updates.length)return;
  const topics=new Map(snapshot.topics.map(topic=>[topic.topicId,topic]));
  for(const {data} of updates){
   const previous=topics.get(data.topicId);
   if(!previous||data.revision>=previous.revision)topics.set(data.topicId,{...previous,...data});
  }
  snapshot={...snapshot,topics:[...topics.values()]};
 }

 async function flush(){
  if(flushTimer){clearTimeout(flushTimer);flushTimer=null;}
  if(flushing)return flushing;
  if(!pending.length||!snapshot)return;
  const batch=pending;
  pending=[];
  flushing=(async()=>{
   const result=await store.applyBatch({
    sourceId:snapshot.sourceId,
    streamId:snapshot.streamId,
    expectedCursor:cursor,
    events:batch,
    skipMissingHistory:!replayHistory
   });
   if(result.stale)throw new SourceError('cursor_stale',200,result);
   cursor=result.cursor;
   lastCommit=result;
   applyDirectoryUpdates(batch);
   content?.noteBatch?.(batch);
   onCommit(result,batch);
   setStatus({
    cursor,
    confirmedThrough:result.confirmedThrough??status.confirmedThrough,
    coverage:result.coverage,
    revision:result.revision,
    degraded:result.degraded,
    events:status.events+batch.length
   });
  })();
  try{await flushing;}
  finally{
   flushing=null;
   if(pending.length&&!stopped&&!flushTimer)flushTimer=setTimeout(()=>{flush().catch(()=>{});},batchMs);
  }
 }

 async function prepareSegment(opened){
  const boundary=snapshot.recovery.earliestEventTime??(snapshot.confirmedThrough??now()-1000)-1000;
  const target=snapshot.cursor;
  const fresh=!opened.segmentId;
  if(fresh){
   const start=snapshot.recovery.earliestAfter??target;
   await store.beginSegment({sourceId:snapshot.sourceId,streamId:snapshot.streamId,cursor:start,confirmedThrough:boundary-1});
   return start;
  }
  const same=opened.sourceId===snapshot.sourceId&&opened.streamId===snapshot.streamId;
  if(!same||needsNewSegment){
   let start=snapshot.recovery.restartAfter??snapshot.recovery.earliestAfter??target;
   if(snapshot.recovery.earliestAfter&&compareCursor(start,snapshot.recovery.earliestAfter)===-1)start=snapshot.recovery.earliestAfter;
   const gapFrom=Math.min(opened.confirmedThrough??boundary,boundary);
   await store.beginSegment({
    sourceId:snapshot.sourceId,
    streamId:snapshot.streamId,
    cursor:start,
    confirmedThrough:boundary-1,
    gap:{from:gapFrom,to:boundary,reason:needsNewSegment?'cursor_expired':'stream_changed'},
    reset:true
   });
   return start;
  }
  return opened.cursor??snapshot.recovery.earliestAfter??target;
 }

 function restoreLocalHistory(opened){
  const segments=(opened.segments??[]).map(({segmentId,from,to,reset})=>({segmentId,from,to,reset}));
  const gaps=opened.gaps??[];
  const coverage={segments,gaps};
  const saved=coverage.segments.filter(segment=>segment.to!==null&&segment.to>=segment.from).at(-1)?.to??null;
  const confirmed=opened.confirmedThrough??saved;
  if(!snapshot&&opened.catalog)snapshot=opened.catalog;
  setStatus({sourceId:opened.sourceId,streamId:opened.streamId,cursor:opened.cursor,confirmedThrough:confirmed,coverage,revision:opened.revision??0});
 }

 async function prepareLiveOnly(opened){
  const coverage=status.coverage,confirmed=status.confirmedThrough;
  const previous=coverage.segments.find(segment=>segment.segmentId===opened.segmentId);
  // The source's watermark may lead or lag the time at which we attach. It
  // describes the source's coverage, not data received by this instance.
  liveFrom=Math.max(now(),(snapshot.confirmedThrough??-1)+1,(confirmed??-1)+1);
  const missingSecond=confirmed===null?null:Math.floor(confirmed/1000)*1000+1000;
  const gap=missingSecond!==null&&missingSecond<liveFrom?{
   from:missingSecond,to:liveFrom,reason:'not_received'
  }:null;
  const {sourceId,streamId,capabilities}=snapshot;
  const topics=snapshot.topics.map(({topicId,title,description,status,bornAt,closedAt,tags,viewpoints,emotionTaxonomy,milestones,revision})=>({
   topicId,title,description,status,bornAt,closedAt,tags,revision,
   viewpoints:viewpoints.map(({id,label})=>({id,label})),
   emotionTaxonomy,milestones
  }));
  await store.beginSegment({
   sourceId,streamId,cursor:snapshot.cursor,
   from:liveFrom,previousThrough:opened.confirmedThrough??(previous?previous.from-1:null),gap,
   reset:Boolean(opened.segmentId),catalog:{sourceId,streamId,capabilities,topics}
  });
  setStatus({confirmedThrough:confirmed,coverage:await store.readCoverage(),revision:opened.revision??0});
 }

 async function backfill(start){
  const target=snapshot.cursor;
  let after=start;
  if(compareCursor(after,target)===1)return after;
  setMode('backfilling',{cursor:after,error:null});
  while(!stopped&&after!==target){
   const {page}=await source.replay({
    after,
    until:target,
    limit:1000,
    state,
    sourceId:snapshot.sourceId,
    streamId:snapshot.streamId,
    capabilities:snapshot.capabilities
   });
   if(page.events.length){
    const result=await store.applyBatch({
     sourceId:snapshot.sourceId,
     streamId:snapshot.streamId,
     expectedCursor:after,
     events:page.events
    });
    if(result.stale)throw new SourceError('cursor_stale',200,result);
    lastCommit=result;
    onCommit(result,page.events);
    setStatus({
     cursor:result.cursor,
     confirmedThrough:result.confirmedThrough,
     coverage:result.coverage,
     revision:result.revision,
     degraded:result.degraded,
     pages:status.pages+1,
     events:status.events+page.events.length
    });
   }
   after=page.nextCursor;
   cursor=after;
   if(page.done)break;
  }
  return after;
 }

 async function live(opened){
  let failure=0;
  while(!stopped){
   abort=new AbortController();
   try{
    await source.events({
     after:cursor,
     state,
     sourceId:snapshot.sourceId,
     streamId:snapshot.streamId,
     capabilities:snapshot.capabilities,
     signal:abort.signal,
     onConnected:async()=>{
      if(!replayHistory)await prepareLiveOnly(opened);
      content?.setAuthorization?.(true);
      setStatus({mode:'live',cursor,error:null,lastFrameAt:now()});
     },
     onHeartbeat:()=>setStatus({lastFrameAt:now()}),
     onEvent:async event=>{
      setStatus({lastFrameAt:now()});
      content?.noteEvent?.(event);
      if(!replayHistory){
       if(event.type==='stream.watermark'&&event.data.confirmedThrough<liveFrom)return;
       if(['record.published','interaction.delta'].includes(event.type)&&event.occurredAt<liveFrom)return;
      }
      pending.push(event);
      if(pending.length>=batchSize)await flush();
      else if(!flushTimer)flushTimer=setTimeout(()=>{flush().catch(()=>{});},batchMs);
     }
    });
    throw new SourceError('stream_ended',200,null);
   }catch(error){
    if(flushTimer){clearTimeout(flushTimer);flushTimer=null;}
    await flush().catch(()=>{});
    content?.setAuthorization?.(false);
    if(stopped)break;
    if(error?.name==='Resync')throw error;
    if(error.code==='stream_changed'||error.code==='cursor_expired'){
     needsNewSegment=true;
     throw new Resync(error.code);
    }
    if(['event_id_conflict','unknown_event_type','contract_version_unsupported','invalid_field','late_event_after_watermark','watermark_regressed','source_mismatch','sse_id_mismatch'].includes(error.code)){
     setMode('error',{error:error.code,message:error.message});
     throw new Resync(error.code);
    }
    setMode('offline',{error:error?.code??'error'});
    if(!replayHistory)throw error;
    const wait=backoff[Math.min(failure++,backoff.length-1)]*(0.8+Math.random()*.4);
    log('[v1-ingest] '+error.code+' — reconnecting in '+Math.round(wait)+'ms');
    await sleep(wait);
   }
  }
 }

 async function run(){
  let failure=0;
  while(!stopped){
   try{
    setMode('starting',{error:null,startedAt:status.startedAt??now()});
    const opened=await store.open();
    if(!replayHistory)restoreLocalHistory(opened);
    snapshot=await source.snapshot();
    if(replayHistory&&opened.sourceId===snapshot.sourceId&&opened.streamId===snapshot.streamId)restoreLocalHistory(opened);
    setStatus({sourceId:snapshot.sourceId,streamId:snapshot.streamId});
    const start=replayHistory?await prepareSegment(opened):snapshot.cursor;
    needsNewSegment=false;
    state=createStreamState();
    seedStateFromSnapshot(state,snapshot);
    // Replayed topic.upsert revisions are history, not regressions against the
    // snapshot directory, so the replayed range rebuilds them from scratch.
    if(replayHistory)state.topics.clear();
    cursor=start;
    if(replayHistory){
     await backfill(start);
     failure=0;
    }
    markWatermarkDelivered(state);
    if(!stopped)await live(opened);
   }catch(error){
    if(stopped)break;
    if(error?.name==='Resync'){
     log('[v1-ingest] resync after '+error.code);
     continue;
    }
    setMode('offline',{error:error?.code??'error',message:String(error?.message??error)});
    content?.setAuthorization?.(false);
    const wait=backoff[Math.min(failure++,backoff.length-1)]*(0.8+Math.random()*.4);
    log('[v1-ingest] '+String(error?.message??error)+' — retrying in '+Math.round(wait)+'ms');
    await sleep(wait);
   }
  }
  setMode('stopped');
 }

 return {
  start(){
   if(loop)return loop;
   stopped=false;
   loop=run().finally(()=>{loop=null;});
   return loop;
  },
  async stop(){
   stopped=true;
   abort?.abort();
   if(flushTimer){clearTimeout(flushTimer);flushTimer=null;}
   await flush().catch(()=>{});
   if(loop)await loop.catch(()=>{});
  },
  status:()=>status,
  snapshot:()=>snapshot,
  latest:()=>lastCommit,
  state:()=>state
 };
}

// Demo platform HTTP service for v1.
// Implements /v1/snapshot, /v1/replay, /v1/events (SSE) and the discussion
// endpoint over the immutable archive, plus a local /control endpoint for the
// fault scenarios used by the integration tests.

import http from 'node:http';
import {openArchive,cursorFor,parseCursor} from './archive.js';
import {discussionPage} from './discussion.js';
import {validateDiscussionQuery,validateReplayQuery,validateSseQuery,LIMITS} from '../../shared/v1/contract.js';

const TOKEN='demo';

function sendJson(res,status,body){
 if(res.writableEnded)return;
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
 res.end(JSON.stringify(body));
}

function sendError(res,status,error,extra={}){
 sendJson(res,status,{error,...extra});
}

function readJson(req,limit=16384){
 return new Promise((resolve,reject)=>{
  let size=0;const chunks=[];
  req.on('data',chunk=>{
   size+=chunk.length;
   if(size>limit){reject(Object.assign(new Error('body too large'),{code:'invalid_request'}));req.destroy();return;}
   chunks.push(chunk);
  });
  req.on('end',()=>{
   try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}'));}
   catch{reject(Object.assign(new Error('invalid json'),{code:'invalid_request'}));}
  });
  req.on('error',reject);
 });
}

export function createDemoSource({dir,port=5400,host='127.0.0.1',token=TOKEN,initialRatio=.9,startAt=null,includeStart=false,speed=1,now=()=>performance.now(),log=()=>{}}={}){
 const archive=openArchive(dir);
 const manifest=archive.manifest;
 const requestedStart=startAt??(manifest.windowStart+Math.floor((manifest.windowEnd-manifest.windowStart)*initialRatio));
 if(!Number.isSafeInteger(requestedStart)||requestedStart<manifest.windowStart||requestedStart>manifest.windowEnd){
  archive.close();
  throw new RangeError('simulation start must be inside the corpus window');
 }
 const state={
  generation:1,
  archivePosition:archive.firstIndexAtOrAfter(requestedStart+(includeStart?1:0))-1,
  simulatedAt:requestedStart,
  clockAt:null,
  earliestIndex:-1,
  paused:false,
  speed:Math.max(1,Math.min(400,speed)),
  duplicate:0,
  revoked:new Set(),
  liveEvents:[],
  revision:0
 };
 const maxArchiveRevision=Math.max(0,...(manifest.corrections??[]));
 const subscriptions=new Set();
 let directoryCache={position:-1,topics:manifest.topics};

 function advanceClock(){
  if(state.clockAt===null)return;
  const tick=now(),elapsed=Math.max(0,tick-state.clockAt);
  state.clockAt=tick;
  if(state.paused)return;
  state.simulatedAt=Math.min(manifest.windowEnd,state.simulatedAt+elapsed*state.speed);
  state.archivePosition=Math.max(state.archivePosition,archive.firstIndexAtOrAfter(Math.floor(state.simulatedAt)+1)-1);
 }

 function streamId(){return 'demo-run-'+state.generation;}
 function cursorAt(index){return cursorFor(state.generation,index);}
 function position(){return state.archivePosition+state.liveEvents.length;}
 function archiveCursorIndex(index){
  if(index<0)return index;
  return index+state.liveEvents.filter(entry=>entry.afterArchive<index).length;
 }
 function earliestEventTime(){return formatEvent(Math.max(0,state.earliestIndex))?.occurredAt??null;}
 function streamChanged(){
  return {error:'stream_changed',sourceId:manifest.sourceId,streamId:streamId(),earliestAfter:cursorAt(state.earliestIndex),earliestEventTime:earliestEventTime()};
 }
 function cursorExpired(){
  return {error:'cursor_expired',sourceId:manifest.sourceId,streamId:streamId(),earliestAfter:cursorAt(state.earliestIndex),earliestEventTime:earliestEventTime()};
 }
 function formatEvent(index){
  const overlayIndex=state.liveEvents.findLastIndex(entry=>entry.index<=index);
  const overlay=state.liveEvents[overlayIndex];
  if(overlay?.index===index)return overlay.event;
  const raw=archive.readEvent(index-overlayIndex-1);
  if(!raw)return null;
  return {
   ...raw,
   streamId:streamId(),
   cursor:cursorAt(index),
   eventId:'e-'+state.generation+'-'+String(index+1).padStart(6,'0'),
   ...(raw.type==='metric.corrected'&&overlay?.revisionOffset?{data:{...raw.data,revision:raw.data.revision+overlay.revisionOffset}}:{})
  };
 }

 function directoryAt(position){
  if(directoryCache.position===position)return directoryCache.topics;
  const topics=manifest.topics.map(topic=>({...topic,viewpoints:topic.viewpoints.map(viewpoint=>({...viewpoint}))}));
  const byId=new Map(topics.map(topic=>[topic.topicId,topic]));
  for(const index of archive.directoryUpdates){
   if(index>position)break;
   const data=archive.readEvent(index).data;
   const current=byId.get(data.topicId);
   if(current)Object.assign(current,{title:data.title,status:data.status,revision:data.revision,viewpoints:data.viewpoints,tags:data.tags,...(data.milestones?{milestones:data.milestones}:{})});
  }
  directoryCache={position,topics};
  return topics;
 }

 function snapshot(){
  advanceClock();
  const watermarkIndex=archive.lastWatermarkAtOrBefore(state.archivePosition);
  const confirmed=watermarkIndex>=0?archive.readEvent(watermarkIndex).data.confirmedThrough:null;
  const restartIndex=Math.max(archiveCursorIndex(watermarkIndex),state.earliestIndex);
  return {
   contractVersion:1,
   sourceId:manifest.sourceId,
   streamId:streamId(),
   cursor:cursorAt(position()),
   simulatedAt:Math.floor(state.simulatedAt),
   confirmedThrough:confirmed,
   recovery:{
    earliestAfter:cursorAt(state.earliestIndex),
    earliestEventTime:earliestEventTime(),
    originComplete:state.earliestIndex===-1,
    restartAfter:cursorAt(restartIndex)
   },
   capabilities:manifest.capabilities,
   topics:directoryAt(state.archivePosition)
  };
 }

 function replay({after,until,limit}){
  advanceClock();
  const query=validateReplayQuery({after,until,limit});
  if(!query.ok)return {status:400,body:{error:'invalid_request',message:query.errors[0].message}};
  const parsedAfter=parseCursor(after),parsedUntil=parseCursor(until);
  if(!parsedAfter||parsedAfter.generation!==state.generation||!parsedUntil||parsedUntil.generation!==state.generation){
   return {status:409,body:streamChanged()};
  }
  if(parsedAfter.index<state.earliestIndex||parsedUntil.index<state.earliestIndex)return {status:410,body:cursorExpired()};
  if(parsedUntil.index>position())return {status:400,body:{error:'invalid_request',message:'until is beyond the snapshot cursor'}};
  if(parsedAfter.index>parsedUntil.index)return {status:400,body:{error:'invalid_request',message:'after is beyond until'}};
  const events=[];let bytes=0;
  for(let index=parsedAfter.index+1;index<=parsedUntil.index;index++){
   const event=formatEvent(index);
   const size=Buffer.byteLength(JSON.stringify(event));
   if(events.length>=query.params.limit||bytes+size>LIMITS.replayBytes)break;
   events.push(event);
   bytes+=size;
  }
  const nextCursor=events.length?events[events.length-1].cursor:after;
  return {status:200,body:{
   contractVersion:1,
   sourceId:manifest.sourceId,
   streamId:streamId(),
   events,
   nextCursor,
   done:nextCursor===until
  }};
 }

 function terminal(res,eventName,body){
  if(res.writableEnded)return;
  res.write('event: '+eventName+'\ndata: '+JSON.stringify(body)+'\n\n');
  res.end();
 }

 function eventsResponse(req,res,url){
  advanceClock();
  const after=url.searchParams.get('after');
  const lastEventId=req.headers['last-event-id']??null;
  const query=validateSseQuery({after,lastEventId});
  if(!query.ok)return sendError(res,400,'invalid_request',{message:query.errors[0].message});
  const parsed=parseCursor(query.params.after);
  if(!parsed||parsed.generation!==state.generation)return sendError(res,409,'stream_changed',streamChanged());
  if(parsed.index<state.earliestIndex)return sendError(res,410,'cursor_expired',cursorExpired());
  if(parsed.index>position())return sendError(res,400,'invalid_request',{message:'after is beyond the published cursor'});
  res.writeHead(200,{
   'Content-Type':'text/event-stream; charset=utf-8',
   'Cache-Control':'no-store, no-transform',
   'X-Accel-Buffering':'no',
   Connection:'keep-alive'
  });
  res.write('retry: 1000\n\n');
  // The starting fence stays fixed while the observer prepares its history.
  // Once its first subscription opens, all subscribers share this clock.
  if(state.clockAt===null)state.clockAt=now();
  const connection={generation:state.generation,index:parsed.index,closed:false,blocked:false};
  let timer,heartbeat;
  const cleanup=()=>{
   if(connection.closed)return;
   connection.closed=true;
   subscriptions.delete(cleanup);
   clearInterval(timer);
   clearInterval(heartbeat);
  };
  subscriptions.add(cleanup);
  const writeChunk=chunk=>{
   if(connection.closed||res.writableEnded)return true;
   if(connection.blocked)return false;
   const ok=res.write(chunk);
   if(!ok)connection.blocked=true;
   return ok;
  };
  const writeFrame=event=>writeChunk('id: '+event.cursor+'\nevent: message\ndata: '+JSON.stringify(event)+'\n\n');
  const finish=(name,body)=>{cleanup();terminal(res,name,body);};
  res.on('drain',()=>{connection.blocked=false;});
  res.on('close',cleanup);
  const tick=()=>{
   if(connection.closed||connection.blocked)return;
   advanceClock();
   if(state.generation!==connection.generation)return finish('terminal',streamChanged());
   if(connection.index<state.earliestIndex)return finish('terminal',cursorExpired());
   const upper=Math.min(position(),connection.index+400);
   while(connection.index<upper){
    const event=formatEvent(++connection.index);
    if(!writeFrame(event))break;
    if(state.duplicate>0){
     state.duplicate--;
     writeFrame(event);
     if(connection.blocked)break;
    }
   }
  };
  timer=setInterval(tick,20);
  heartbeat=setInterval(()=>{
   writeChunk(': heartbeat\n\n');
  },LIMITS.heartbeatMs);
 }

 async function discussion(res,topicId,url){
  advanceClock();
  const records=archive.recordsFor(topicId);
  if(!records)return sendError(res,404,'topic_not_found');
  const params=url.searchParams;
  const query=validateDiscussionQuery({
   from:params.has('from')?Number(params.get('from')):undefined,
   to:params.has('to')?Number(params.get('to')):undefined,
   sort:params.get('sort')??undefined,
   cursor:params.get('cursor')??undefined,
   limit:params.has('limit')?Number(params.get('limit')):undefined,
   viewpointId:params.get('viewpointId')??undefined,
   emotionId:params.get('emotionId')??undefined
  });
  if(!query.ok)return sendError(res,400,'invalid_request',{message:query.errors[0].message});
  const page=discussionPage(records,{topicId,...query.params,revoked:state.revoked,through:Math.floor(state.simulatedAt)});
  if(page.invalidCursor)return sendError(res,400,'invalid_cursor');
  sendJson(res,200,page);
 }

 function controlBody(){
  advanceClock();
  return {
   ok:true,
   generation:state.generation,
   streamId:streamId(),
   position:position(),
   cursor:cursorAt(position()),
   simulatedAt:Math.floor(state.simulatedAt),
   earliestIndex:state.earliestIndex,
   paused:state.paused,
   speed:state.speed,
   duplicate:state.duplicate,
   revoked:[...state.revoked],
   liveEvents:state.liveEvents.length
  };
 }

 async function control(req,res){
  const body=await readJson(req);
  advanceClock();
  if(typeof body.paused==='boolean')state.paused=body.paused;
  if(Number.isFinite(Number(body.speed))&&body.speed!==null)state.speed=Math.max(1,Math.min(400,Number(body.speed)));
  if(Number.isFinite(Number(body.duplicate)))state.duplicate=Math.max(0,Math.min(1000,Number(body.duplicate)));
  if(body.expire===true)state.earliestIndex=position();
  if(body.retract)state.revoked.add(String(body.retract));
  if(body.correct){
   const change=body.correct;
   const revision=Math.max(state.revision+maxArchiveRevision+1,Number(change.revision)||0);
   state.revision=revision;
   const index=position()+1,time=Math.floor(state.simulatedAt);
   state.liveEvents.push({
    index,afterArchive:state.archivePosition,revisionOffset:revision,event:{
    contractVersion:1,
    sourceId:manifest.sourceId,
    streamId:streamId(),
    cursor:cursorAt(index),
    eventId:'e-'+state.generation+'-'+String(index+1).padStart(6,'0'),
    occurredAt:time,
    publishedAt:time,
    type:'metric.corrected',
    data:{revision,changes:[{
     effectiveAt:Number(change.effectiveAt),
     topicId:change.topicId,
     layer:change.layer??'post',
     viewpointId:change.viewpointId??null,
     emotionId:change.emotionId??null,
     metric:change.metric??'likes',
     delta:Number(change.delta)||-1
    }]}
   }
   });
  }
  if(body.seek!==undefined||body.seekIndex!==undefined||body.seekMs!==undefined){
   let target;
   if(typeof body.seek==='string')target=archive.indexForCursor(body.seek,state.generation);
   else if(Number.isFinite(Number(body.seekIndex)))target=Math.max(0,Math.min(archive.count-1,Number(body.seekIndex)));
   else target=Math.min(archive.count-1,archive.firstIndexAtOrAfter(Number(body.seekMs??body.seek)));
   if(target===null||target===undefined)return sendError(res,400,'invalid_request',{message:'unknown seek position'});
   state.generation++;
   state.archivePosition=target;
   state.simulatedAt=archive.timeAt(target);
   state.clockAt=null;
   state.earliestIndex=target;
   state.liveEvents=[];
   state.revision=0;
   directoryCache={position:-1,topics:manifest.topics};
  }
  sendJson(res,200,controlBody());
 }

 const server=http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://localhost');
   if(url.pathname==='/health')return sendJson(res,200,controlBody());
   if(token&&req.headers.authorization!=='Bearer '+token)return sendError(res,401,'unauthorized');
   if(url.pathname==='/v1/snapshot')return sendJson(res,200,snapshot());
   if(url.pathname==='/v1/replay'){
    const result=replay({after:url.searchParams.get('after'),until:url.searchParams.get('until'),limit:url.searchParams.has('limit')?Number(url.searchParams.get('limit')):undefined});
    return sendJson(res,result.status,result.body);
   }
   if(url.pathname==='/v1/events')return eventsResponse(req,res,url);
   const discussionRoute=url.pathname.match(/^\/v1\/topics\/([^/]+)\/discussion$/);
   if(discussionRoute)return discussion(res,decodeURIComponent(discussionRoute[1]),url);
   if(url.pathname==='/control'&&req.method==='POST')return control(req,res);
   sendError(res,404,'not_found');
  }catch(error){
   if(res.headersSent){res.destroy();return;}
   if(error?.code==='invalid_request')return sendError(res,400,'invalid_request');
   sendError(res,500,'server_error',{message:String(error?.message??error)});
  }
 });

 const instance={
  server,
  archive,
  state,
  manifest,
  snapshot,
  controlBody,
  async listen(){
   await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,host,()=>{server.off('error',reject);resolve();});
   });
   const address=server.address();
   log('[v1-demo] '+manifest.stats.records+' records / '+manifest.stats.events+' events');
   log('[v1-demo] listening http://'+host+':'+address.port+'  token='+(token||'none'));
   return address.port;
  },
  async close(){
   for(const cleanup of subscriptions)cleanup();
   if(server.closeAllConnections)server.closeAllConnections();
   await new Promise(resolve=>server.close(resolve));
   archive.close();
  },
  port:()=>server.address()?.port??null
 };
 return instance;
}

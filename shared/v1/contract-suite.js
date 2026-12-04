// Adapter contract runner (V1-01). Two layers:
// - runFixtureContract(): offline self-check of the shared validators and
//   fixtures; no network, always safe to run in `npm test`.
// - runSourceContract(): read-only checks against a platform adapter or the
//   demo source (snapshot, bounded replay, SSE, discussion, error codes).
// Fault controls stay with V1-04; their expectations are exported from
// fixtures.js as FAULT_SCENARIOS.

import {
 LIMITS,
 applyEvent,
 createStreamState,
 seedStateFromSnapshot,
 utf8Bytes,
 validateDiscussion,
 validateDiscussionQuery,
 validateEvent,
 validateEventBatch,
 validatePlatformError,
 validateReplayPage,
 validateRestartPoint,
 validateSnapshot,
 validateSseFrame
} from './contract.js';
import {createSseParser} from './sse.js';
import {decayHeat,recordHeat} from '../heat.js';
import {
 ABNORMAL_BATCHES,
 ABNORMAL_DISCUSSIONS,
 ABNORMAL_ERRORS,
 ABNORMAL_EVENTS,
 ABNORMAL_PAGES,
 ABNORMAL_QUERIES,
 ABNORMAL_SNAPSHOTS,
 ABNORMAL_SSE,
 ALLOWED_RECORDS,
 DEMO_DISCUSSION,
 DEMO_DISCUSSION_QUERY,
 DEMO_EMPTY_PAGE,
 DEMO_EVENTS,
 DEMO_PAGES,
 DEMO_RETRY_PAGE,
 DEMO_SNAPSHOT,
 DEMO_SSE,
 DEMO_STREAM,
 DEMO_TERMINAL_SSE,
 ERROR_FIXTURES,
 HOUSING_DISCUSSION_REVOKED,
 MINIMAL_CASE,
 NEXT_EVENTS,
 NEXT_SNAPSHOT,
 NEXT_STREAM,
 SOURCE,
 T0,
  makeLargePage,
  makeOversizedSseFrame,
  makeWidePage
} from './fixtures.js';

const close=(actual,expected)=>Math.abs(actual-expected)<1e-6;
const codes=result=>result.errors.map(item=>item.code);

function expectOk(result,label){
 if(!result.ok)throw new Error(label+': '+result.errors.map(item=>item.code+'@'+item.path).join(', '));
 return result;
}
function expectCode(result,code,label){
 if(result.ok)throw new Error(label+': expected '+code+' but validation passed');
 if(!result.errors.some(item=>item.code===code))throw new Error(label+': expected '+code+', got '+codes(result).join(', '));
}
function expectNoCode(result,code,label){
 if(result.errors.some(item=>item.code===code))throw new Error(label+': unexpected '+code);
}
function stateWith(events){
 const state=createStreamState();
 expectOk(validateEventBatch(events,{sourceId:SOURCE,streamId:DEMO_STREAM,state}),'setup');
 return state;
}
function pageContext(page,extra={}){
 return {sourceId:DEMO_SNAPSHOT.sourceId,streamId:DEMO_SNAPSHOT.streamId,after:page.after,until:page.until,limit:page.limit,...extra};
}

export function runFixtureContract(){
 const checks=[];
 const check=(id,fn)=>{
  try{
   const detail=fn();
   checks.push({id,ok:true,detail:detail??null});
  }catch(error){
   checks.push({id,ok:false,error:String(error?.message||error)});
  }
 };

 check('fixture:snapshot',()=>{
  expectOk(validateSnapshot(DEMO_SNAPSHOT),'snapshot');
  return {sourceId:DEMO_SNAPSHOT.sourceId,streamId:DEMO_SNAPSHOT.streamId,cursor:DEMO_SNAPSHOT.cursor};
 });
 check('fixture:snapshot-abnormal',()=>{
  for(const item of ABNORMAL_SNAPSHOTS)expectCode(validateSnapshot(item.value,item.ctx),item.expected,item.id);
  return {cases:ABNORMAL_SNAPSHOTS.length};
 });
 check('fixture:events',()=>{
  const state=createStreamState();
  const result=validateEventBatch(DEMO_EVENTS,{sourceId:SOURCE,streamId:DEMO_STREAM,capabilities:DEMO_SNAPSHOT.capabilities,state});
  expectOk(result,'events');
  if(result.duplicates.length)throw new Error('fresh delivery reported duplicates');
  if(state.lastWatermark!==T0+2000)throw new Error('watermark not applied');
  if(state.records.get('c-1')?.parentId!=='p-1')throw new Error('comment parent not tracked');
  return {events:DEMO_EVENTS.length,watermark:state.lastWatermark};
 });
 check('fixture:pages',()=>{
  const state=seedStateFromSnapshot(createStreamState(),DEMO_SNAPSHOT);
  const first=validateReplayPage(DEMO_PAGES[0].value,pageContext(DEMO_PAGES[0],{state}));
  expectOk(first,'page 1');
  if(DEMO_PAGES[0].value.nextCursor!=='c-011')throw new Error('page 1 boundary moved');
  const second=validateReplayPage(DEMO_PAGES[1].value,pageContext(DEMO_PAGES[1],{state}));
  expectOk(second,'page 2');
  if(!DEMO_PAGES[1].value.done)throw new Error('page 2 must be terminal');
  const empty=validateReplayPage(DEMO_EMPTY_PAGE.value,pageContext(DEMO_EMPTY_PAGE));
  expectOk(empty,'empty terminal page');
  return {pages:2,nextCursor:DEMO_PAGES[1].value.nextCursor};
 });
 check('fixture:duplicate-delivery',()=>{
  const state=seedStateFromSnapshot(createStreamState(),DEMO_SNAPSHOT);
  expectOk(validateReplayPage(DEMO_PAGES[0].value,pageContext(DEMO_PAGES[0],{state})),'first delivery');
  expectOk(validateReplayPage(DEMO_PAGES[1].value,pageContext(DEMO_PAGES[1],{state})),'second page');
  const retry=validateReplayPage(DEMO_RETRY_PAGE.value,pageContext(DEMO_RETRY_PAGE,{state}));
  expectOk(retry,'retry');
  if(retry.duplicates.length!==DEMO_RETRY_PAGE.value.events.length)throw new Error('retry was not recognized as duplicate delivery');
  if(state.lastCorrectionRevision!==1)throw new Error('duplicate delivery double-applied a correction');
  return {duplicates:retry.duplicates.length};
 });
 check('fixture:sse',()=>{
  const state=seedStateFromSnapshot(createStreamState(),DEMO_SNAPSHOT);
  expectOk(validateReplayPage(DEMO_PAGES[0].value,pageContext(DEMO_PAGES[0],{state})),'page 1');
  const parser=createSseParser();
  const pushed=parser.push(DEMO_SSE);
  const ended=parser.end();
  if(pushed.error||ended.error)throw new Error('SSE parser error');
  const frames=[...pushed.frames,...ended.frames];
  const heartbeats=frames.filter(frame=>frame.heartbeat).length;
  if(heartbeats!==2)throw new Error('expected two heartbeat frames, got '+heartbeats);
  let applied=0;
  for(const frame of frames){
   const result=validateSseFrame(frame,{sourceId:SOURCE,streamId:DEMO_STREAM,capabilities:DEMO_SNAPSHOT.capabilities,state});
   expectOk(result,'frame '+(frame.id??'heartbeat'));
   if(result.heartbeat||result.duplicate)continue;
   const appliedResult=applyEvent(state,result.event);
   if(appliedResult.duplicate)throw new Error('frame was validated twice');
   applied++;
  }
  if(applied!==2)throw new Error('expected the correction and retraction to apply, got '+applied);
  const terminalPush=parser.push(DEMO_TERMINAL_SSE);
  const terminal=terminalPush.frames[0];
  if(!terminal||terminal.event!=='terminal')throw new Error('terminal frame missing');
  expectOk(validateSseFrame(terminal,{}),'terminal frame');
  if(terminal.id!==null)throw new Error('terminal frame must not carry an id');
  return {frames:frames.length,heartbeats,applied,terminal:true};
 });
 check('fixture:discussion',()=>{
  const query=validateDiscussionQuery(DEMO_DISCUSSION_QUERY);
  expectOk(query,'query');
  const result=validateDiscussion(DEMO_DISCUSSION,{...query.params,topicId:'transit',allowedRecordIds:ALLOWED_RECORDS.transit});
  expectOk(result,'discussion');
  if(result.count!==3)throw new Error('expected three records');
  const revoked=validateDiscussion(HOUSING_DISCUSSION_REVOKED,{topicId:'housing',from:T0,to:T0+3600000,revokedRecordIds:['p-2'],allowedRecordIds:ALLOWED_RECORDS.housingRevoked});
  expectOk(revoked,'revoked page');
  return {records:result.count};
 });
 check('fixture:discussion-abnormal',()=>{
  for(const item of ABNORMAL_DISCUSSIONS){
   const ctx={topicId:'transit',...DEMO_DISCUSSION_QUERY,...(item.ctx??{})};
   expectCode(validateDiscussion(item.value,ctx),item.expected,item.id);
  }
  for(const item of ABNORMAL_QUERIES)expectCode(validateDiscussionQuery(item.value),item.expected,item.id);
  return {cases:ABNORMAL_DISCUSSIONS.length+ABNORMAL_QUERIES.length};
 });
 check('fixture:errors',()=>{
  for(const [name,fixture] of Object.entries(ERROR_FIXTURES))expectOk(validatePlatformError(fixture.body,{status:fixture.status}),name);
  for(const item of ABNORMAL_ERRORS)expectCode(validatePlatformError(item.body,{status:item.status}),item.expected,item.id);
  return {cases:Object.keys(ERROR_FIXTURES).length+ABNORMAL_ERRORS.length};
 });
 check('fixture:abnormal-events',()=>{
  for(const item of ABNORMAL_EVENTS){
   const state=item.setup?stateWith(item.setup):createStreamState();
   expectCode(validateEvent(item.value,{...item.ctx,state}),item.expected,item.id);
  }
  return {cases:ABNORMAL_EVENTS.length};
 });
 check('fixture:abnormal-batches',()=>{
  for(const item of ABNORMAL_BATCHES){
   const state=item.setup?stateWith(item.setup):createStreamState();
   const result=validateEventBatch(item.elements,{sourceId:SOURCE,streamId:DEMO_STREAM,state});
   expectCode(result,item.expected,item.id);
  }
  return {cases:ABNORMAL_BATCHES.length};
 });
 check('fixture:abnormal-pages',()=>{
  for(const item of ABNORMAL_PAGES){
   const ctx={sourceId:SOURCE,streamId:DEMO_STREAM,after:item.after,until:item.until,limit:item.limit??LIMITS.replayEvents};
   expectCode(validateReplayPage(item.value,ctx),item.expected,item.id);
  }
  const large=makeLargePage();
  expectCode(validateReplayPage(large,{sourceId:SOURCE,streamId:DEMO_STREAM,after:'c-000',until:large.events[0].cursor}),'event_too_large','oversized event');
  const wide=makeWidePage();
  expectCode(validateReplayPage(wide,{sourceId:SOURCE,streamId:DEMO_STREAM,after:'c-000',until:wide.events[wide.events.length-1].cursor}),'page_too_large','wide page');
  const parser=createSseParser();
  const oversized=parser.push(makeOversizedSseFrame());
  if(oversized.error?.code!=='sse_frame_too_large')throw new Error('oversized SSE frame was not rejected');
  return {cases:ABNORMAL_PAGES.length+2};
 });
 check('fixture:abnormal-sse',()=>{
  const state=seedStateFromSnapshot(createStreamState(),DEMO_SNAPSHOT);
  expectOk(validateReplayPage(DEMO_PAGES[0].value,pageContext(DEMO_PAGES[0],{state})),'page 1');
  for(const item of ABNORMAL_SSE)expectCode(validateSseFrame(item.frame,{sourceId:SOURCE,streamId:DEMO_STREAM,state}),item.expected,item.id);
  return {cases:ABNORMAL_SSE.length};
 });
 check('fixture:next-generation',()=>{
  expectOk(validateSnapshot(NEXT_SNAPSHOT,{expectSourceId:SOURCE,expectStreamId:NEXT_STREAM}),'next snapshot');
  const state=createStreamState();
  expectOk(validateEventBatch(NEXT_EVENTS,{sourceId:SOURCE,streamId:NEXT_STREAM,state}),'next events');
  expectCode(validateReplayPage(DEMO_PAGES[1].value,pageContext(DEMO_PAGES[1],{streamId:NEXT_STREAM})),'stream_changed','old page under a new generation');
  return {streamId:NEXT_STREAM,events:NEXT_EVENTS.length};
 });
 check('fixture:restart-point',()=>{
  expectOk(validateRestartPoint(DEMO_SNAPSHOT,DEMO_PAGES[0].value.events),'restart at c-000');
  const late={...DEMO_SNAPSHOT,recovery:{...DEMO_SNAPSHOT.recovery,restartAfter:'c-012'}};
  expectCode(validateRestartPoint(late,DEMO_PAGES[0].value.events),'restart_after_too_late','restart after a pending event');
  return {restartAfter:DEMO_SNAPSHOT.recovery.restartAfter};
 });
 check('fixture:minimal-case',()=>{
  const expected=MINIMAL_CASE.expected;
  const initial=recordHeat({layer:'post',metrics:{likes:2}});
  const corrected=recordHeat({layer:'post',metrics:{likes:1}});
  if(initial!==expected.afterConfirmAtSecondT.heat)throw new Error('initial heat '+initial+' != '+expected.afterConfirmAtSecondT.heat);
  if(corrected!==expected.afterCorrectionAtSecondT.latest)throw new Error('latest heat '+corrected+' != '+expected.afterCorrectionAtSecondT.latest);
  if(!close(decayHeat(initial,30*60000),expected.afterCorrectionAtTPlus30.original))throw new Error('original value after 30 minutes does not decay to half');
  if(!close(decayHeat(corrected,30*60000),expected.afterCorrectionAtTPlus30.latest))throw new Error('latest value after 30 minutes does not decay to half');
  if(expected.correctionBeforeFirstConfirmAtTPlus30.original!==expected.correctionBeforeFirstConfirmAtTPlus30.latest)throw new Error('pre-confirmation correction must make both versions equal');
  const state=createStreamState();
  const result=validateEventBatch([...MINIMAL_CASE.events,MINIMAL_CASE.correction],{sourceId:SOURCE,streamId:DEMO_STREAM,state});
  expectOk(result,'minimal events');
  const second={...MINIMAL_CASE.laterWatermark,eventId:'e-600',cursor:'c-600'};
  expectOk(validateEventBatch([second],{sourceId:SOURCE,streamId:DEMO_STREAM,state}),'later watermark');
  return {heat:initial,latest:corrected,half:expected.afterCorrectionAtTPlus30.latest};
 });
 return checks;
}

function parseBody(text){
 try{return JSON.parse(text);}catch{return undefined;}
}

function requestSignal(timeoutMs,external){
 const timeout=AbortSignal.timeout(timeoutMs);
 return external?AbortSignal.any([external,timeout]):timeout;
}

async function readSseFrames(response,signal,parser){
 const reader=response.body.getReader();
 const frames=[];
 try{
  while(true){
   const {value,done}=await reader.read();
   if(done)break;
   const result=parser.push(value);
   frames.push(...result.frames);
   if(result.error)return {frames,error:result.error};
  }
 }catch(error){
  if(!signal.aborted)throw error;
 }finally{
  reader.cancel().catch(()=>{});
 }
 return {frames,error:null,incomplete:parser.end().incomplete};
}

export async function runSourceContract(options={}){
 const {
  baseUrl,
  token,
  fetchImpl=globalThis.fetch,
  timeoutMs=10000,
  liveMs=Math.max(1500,Math.min(10000,options.liveMs??5000)),
  pages=1,
  pageSize=1,
  checkAuth=true,
  requireReplay=true
 }=options;
 if(!baseUrl)throw new Error('runSourceContract needs baseUrl');
 if(typeof fetchImpl!=='function')throw new Error('runSourceContract needs fetch');
 const checks=[];
 const authHeaders=token?{Authorization:'Bearer '+token}:{};
 const route=path=>new URL(path,baseUrl).toString();

 async function call(path,{headers={},auth=true,signal,method='GET'}={}){
  return fetchImpl(route(path),{
   method,
   headers:{Accept:'application/json',...(auth?authHeaders:{}),...headers},
   signal:requestSignal(timeoutMs,signal)
  });
 }
 async function jsonCheck(id,fn){
  try{
   const detail=await fn();
   checks.push({id,ok:true,detail:detail??null});
  }catch(error){
   checks.push({id,ok:false,error:String(error?.message||error)});
  }
 }

 await jsonCheck('source:auth',async()=>{
  if(!checkAuth||!token)return {skipped:true,reason:'no token configured'};
  const response=await call('/v1/snapshot',{auth:false});
  const body=parseBody(await response.text());
  if(response.status!==401)throw new Error('unauthenticated request returned '+response.status+' instead of 401');
  expectOk(validatePlatformError(body,{status:401}),'unauthorized body');
  return {status:401};
 });

 let snapshot;
 await jsonCheck('source:snapshot',async()=>{
  const response=await call('/v1/snapshot');
  const text=await response.text();
  const body=parseBody(text);
  if(response.status!==200)throw new Error('snapshot returned '+response.status+': '+(body?.error??text.slice(0,160)));
  expectOk(validateSnapshot(body,{requireReplay}),'snapshot');
  snapshot=body;
  return {sourceId:body.sourceId,streamId:body.streamId,cursor:body.cursor,confirmedThrough:body.confirmedThrough,topics:body.topics.length,bytes:utf8Bytes(text)};
 });

 if(!snapshot){
  if(requireReplay)checks.push({id:'source:replay',ok:false,error:'skipped: snapshot is unavailable'});
  checks.push({id:'source:sse',ok:false,error:'skipped: snapshot is unavailable'});
  checks.push({id:'source:discussion',ok:false,error:'skipped: snapshot is unavailable'});
  return checks;
 }

 let firstPageEvents=null;
 await jsonCheck('source:replay',async()=>{
  if(!requireReplay)return {skipped:true,reason:'live-only adapter'};
  const until=snapshot.cursor;
  const empty=await call('/v1/replay?after='+encodeURIComponent(until)+'&until='+encodeURIComponent(until)+'&limit=1');
  const emptyText=await empty.text();
  const emptyBody=parseBody(emptyText);
  if(empty.status!==200)throw new Error('empty replay returned '+empty.status+': '+(emptyBody?.error??emptyText.slice(0,160)));
  expectOk(validateReplayPage(emptyBody,{sourceId:snapshot.sourceId,streamId:snapshot.streamId,after:until,until,limit:1}),'empty page');
  const state=seedStateFromSnapshot(createStreamState(),snapshot);
  const start=snapshot.recovery.restartAfter??snapshot.recovery.earliestAfter??until;
  let after=start,total=0,lastPage=null;
  for(let index=0;index<pages;index++){
   const response=await call('/v1/replay?after='+encodeURIComponent(after)+'&until='+encodeURIComponent(until)+'&limit='+pageSize);
   const text=await response.text();
   const body=parseBody(text);
   if(response.status!==200)throw new Error('replay returned '+response.status+': '+(body?.error??text.slice(0,160)));
   expectOk(validateReplayPage(body,{
    sourceId:snapshot.sourceId,
    streamId:snapshot.streamId,
    after,
    until,
    limit:pageSize,
    bytes:utf8Bytes(text),
    state,
    capabilities:snapshot.capabilities
   }),'page '+index);
   total+=body.events.length;
   lastPage=body;
   if(index===0)firstPageEvents=body.events;
   if(body.done)break;
   after=body.nextCursor;
  }
  return {start,events:total,nextCursor:lastPage?.nextCursor??null,done:lastPage?.done??null};
 });

 await jsonCheck('source:restart-point',async()=>{
  if(!firstPageEvents)return {skipped:true,reason:'no replay page'};
  expectOk(validateRestartPoint(snapshot,firstPageEvents),'restart point');
  return {restartAfter:snapshot.recovery.restartAfter,events:firstPageEvents.length};
 });

 await jsonCheck('source:sse',async()=>{
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(new Error('live window elapsed')),liveMs);
  try{
   const response=await call('/v1/events?after='+encodeURIComponent(snapshot.cursor),{headers:{Accept:'text/event-stream'},signal:controller.signal});
   if(response.status!==200){
    const body=parseBody(await response.text());
    throw new Error('SSE returned '+response.status+': '+(body?.error??''));
   }
   const type=response.headers.get('content-type')??'';
   if(!type.includes('text/event-stream'))throw new Error('SSE content-type is '+type);
   const parser=createSseParser();
   const state=seedStateFromSnapshot(createStreamState(),snapshot);
   const collected=await readSseFrames(response,controller.signal,parser);
   if(collected.error)throw new Error(collected.error.code+': '+collected.error.message);
   let messages=0,heartbeats=0;
   for(const frame of collected.frames){
    const result=validateSseFrame(frame,{sourceId:snapshot.sourceId,streamId:snapshot.streamId,capabilities:snapshot.capabilities,state});
    expectOk(result,'SSE frame '+(frame.id??frame.event));
    if(result.heartbeat){heartbeats++;continue;}
    if(frame.event==='message'){
     messages++;
     if(!result.duplicate)applyEvent(state,result.event);
    }
   }
   return {frames:collected.frames.length,messages,heartbeats,incomplete:collected.incomplete??false};
  }finally{
   clearTimeout(timer);
  }
 });

 await jsonCheck('source:sse-id-conflict',async()=>{
  const response=await call('/v1/events?after='+encodeURIComponent(snapshot.cursor),{headers:{'Last-Event-ID':'contract-mismatch'}});
  const body=parseBody(await response.text());
  if(response.status!==400)throw new Error('mismatched after/Last-Event-ID returned '+response.status);
  expectOk(validatePlatformError(body,{status:400}),'invalid_request body');
  return {status:400};
 });

 const topic=snapshot.topics[0]??null;
 // The discussion window is content-side and independent of the statistics
 // watermark; probe the range where the snapshot says events exist.
 const earliest=snapshot.recovery?.earliestEventTime??0;
 const windowTo=Math.max(snapshot.confirmedThrough??0,earliest);
 const window={from:Math.max(earliest,windowTo-6*3600000),to:windowTo};

 await jsonCheck('source:discussion',async()=>{
  if(!snapshot.capabilities.discussion)return {skipped:true,reason:'discussion capability not declared'};
  if(!topic)return {skipped:true,reason:'empty topic directory'};
  if(snapshot.confirmedThrough===null)return {skipped:true,reason:'empty source'};
  const query=validateDiscussionQuery({...window,sort:'time',limit:20});
  expectOk(query,'discussion query');
  const response=await call('/v1/topics/'+encodeURIComponent(topic.topicId)+'/discussion?from='+query.params.from+'&to='+query.params.to+'&sort=time&limit=20');
  const text=await response.text();
  const body=parseBody(text);
  if(response.status!==200)throw new Error('discussion returned '+response.status+': '+(body?.error??text.slice(0,160)));
  const result=validateDiscussion(body,{...query.params,topicId:topic.topicId});
  expectOk(result,'discussion');
  return {topicId:topic.topicId,posts:body.posts.length,records:result.count,nextCursor:body.nextCursor??null};
 });

 await jsonCheck('source:discussion-not-found',async()=>{
  if(!snapshot.capabilities.discussion)return {skipped:true,reason:'discussion capability not declared'};
  const response=await call('/v1/topics/contract-unknown-topic/discussion?from='+window.from+'&to='+window.to+'&limit=1');
  const body=parseBody(await response.text());
  if(response.status!==404)throw new Error('unknown topic returned '+response.status);
  expectOk(validatePlatformError(body,{status:404}),'topic_not_found body');
  return {status:404};
 });

 await jsonCheck('source:discussion-cursor',async()=>{
  if(!snapshot.capabilities.discussion)return {skipped:true,reason:'discussion capability not declared'};
  if(!topic||snapshot.confirmedThrough===null)return {skipped:true,reason:'no discussion window'};
  const response=await call('/v1/topics/'+encodeURIComponent(topic.topicId)+'/discussion?from='+window.from+'&to='+window.to+'&limit=1&cursor=contract-invalid-cursor');
  const body=parseBody(await response.text());
  if(response.status!==400)throw new Error('invalid cursor returned '+response.status);
  if(body?.error!=='invalid_cursor')throw new Error('invalid cursor error is '+body?.error);
  return {status:400,error:body.error};
 });

 return checks;
}

export async function runContractChecks(options={}){
 const checks=[];
 if(options.fixtures!==false)checks.push(...runFixtureContract());
 if(options.baseUrl)checks.push(...await runSourceContract(options));
 return {ok:checks.every(check=>check.ok),checks};
}

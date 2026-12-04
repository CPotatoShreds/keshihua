import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {
 FAILURES,
 applyEvent,
 compareCursor,
 createStreamState,
 markWatermarkDelivered,
 seedStateFromSnapshot,
 validateDiscussion,
 validateDiscussionQuery,
 validateEvent,
 validateEventBatch,
 validatePlatformError,
 validateReplayPage,
 validateReplayQuery,
 validateRestartPoint,
 validateSnapshot,
 validateSseFrame,
 validateSseQuery
} from '../shared/v1/contract.js';
import {createSseParser,parseSseText} from '../shared/v1/sse.js';
import * as F from '../shared/v1/fixtures.js';
import * as V1 from '../shared/v1/index.js';
import {runFixtureContract,runSourceContract} from '../shared/v1/contract-suite.js';

const codes=result=>result.errors.map(item=>item.code);
const failureText=checks=>checks.filter(check=>!check.ok).map(check=>check.id+': '+check.error).join('\n');

test('the shared v1 module publishes the documented surface',()=>{
 for(const name of ['validateSnapshot','validateEvent','validateEventBatch','validateReplayPage','validateDiscussion','validateSseFrame','createStreamState','markWatermarkDelivered']){
  assert.equal(typeof V1[name],'function',name);
 }
 assert.equal(V1.CONTRACT_VERSION,1);
 assert.equal(V1.LIMITS.sseFrameBytes,256*1024);
});

test('the frozen fixtures pass every shared contract check',()=>{
 const checks=runFixtureContract();
 assert.equal(checks.filter(check=>!check.ok).length,0,failureText(checks));
 assert.ok(checks.some(check=>check.id==='fixture:minimal-case'));
 assert.ok(checks.some(check=>check.id==='fixture:duplicate-delivery'));
});

test('the minimal numeric case encodes the documented heat values',()=>{
 const expected=F.MINIMAL_CASE.expected;
 assert.deepEqual(expected.afterConfirmAtSecondT,{heat:360,viewpoint:{increase:360},emotion:{e05:360},publications:1});
 assert.deepEqual(expected.afterCorrectionAtSecondT,{original:360,latest:330});
 assert.deepEqual(expected.afterCorrectionAtTPlus30,{original:180,latest:165});
 assert.deepEqual(expected.correctionBeforeFirstConfirmAtTPlus30,{original:165,latest:165});
 const state=createStreamState();
 const first=validateEventBatch(F.MINIMAL_CASE.events,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.equal(first.ok,true,JSON.stringify(first.errors));
 assert.equal(state.lastWatermark,F.MINIMAL_CASE.second);
 const correction=validateEventBatch([F.MINIMAL_CASE.correction],{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.equal(correction.ok,true,JSON.stringify(correction.errors));
 assert.equal(state.lastCorrectionRevision,1);
 const retry=validateEventBatch([F.MINIMAL_CASE.correction],{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.equal(retry.ok,true);
 assert.deepEqual(retry.duplicates,[F.MINIMAL_CASE.correction.eventId]);
 assert.equal(state.lastCorrectionRevision,1);
});

test('a watermark rejects late ordinary statistics and allows corrections',()=>{
 const state=createStreamState();
 const applied=validateEventBatch(F.DEMO_EVENTS,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.equal(applied.ok,true,JSON.stringify(applied.errors));
 assert.equal(state.watermarkDelivered,true);
 const late=validateEvent(F.buildEvent(200,F.T0+1000,'interaction.delta',{topicId:'transit',recordId:'p-1',layer:'post',viewpointId:'increase',emotionId:'e05',metric:'likes',delta:1}),{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.ok(codes(late).includes('late_event_after_watermark'),JSON.stringify(late.errors));
 assert.equal(FAILURES.late_event_after_watermark,'stop');
 const correction={...F.DEMO_EVENTS[11],eventId:'e-901',cursor:'c-901',data:{...F.DEMO_EVENTS[11].data,revision:2}};
 assert.equal(validateEvent(correction,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state}).ok,true);
});

test('replaying history below the snapshot watermark is not treated as late',()=>{
 const state=seedStateFromSnapshot(createStreamState(),F.DEMO_SNAPSHOT);
 assert.equal(state.watermarkDelivered,false);
 const backfill=validateEventBatch(F.DEMO_EVENTS.slice(0,5),{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.equal(backfill.ok,true,JSON.stringify(backfill.errors));
 // Older watermarks inside the replay range are history, not a regression
 // against the snapshot's confirmed second.
 const older=validateEvent(F.buildEvent(205,F.T0-1500,'stream.watermark',{confirmedThrough:F.T0-2000}),{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.equal(older.ok,true,JSON.stringify(older.errors));
 markWatermarkDelivered(state);
 assert.equal(state.lastWatermark,F.DEMO_SNAPSHOT.confirmedThrough);
 const late=validateEvent(F.buildEvent(201,F.DEMO_SNAPSHOT.confirmedThrough,'interaction.delta',{topicId:'transit',recordId:'p-1',layer:'post',viewpointId:'increase',emotionId:'e05',metric:'likes',delta:1}),{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.ok(codes(late).includes('late_event_after_watermark'));
});

test('adjacent replay pages advance by fixed boundaries and retries do not double-apply',()=>{
 const state=seedStateFromSnapshot(createStreamState(),F.DEMO_SNAPSHOT);
 const context={sourceId:F.SOURCE,streamId:F.DEMO_STREAM};
 const first=validateReplayPage(F.DEMO_PAGES[0].value,{...context,after:'c-000',until:'c-013',state});
 assert.equal(first.ok,true,JSON.stringify(first.errors));
 assert.equal(first.applied.length,11);
 const second=validateReplayPage(F.DEMO_PAGES[1].value,{...context,after:'c-011',until:'c-013',state});
 assert.equal(second.ok,true,JSON.stringify(second.errors));
 assert.equal(second.applied.length,2);
 const before={events:state.events.size,corrections:state.lastCorrectionRevision,watermark:state.lastWatermark};
 const retry=validateReplayPage(F.DEMO_RETRY_PAGE.value,{...context,after:'c-000',until:'c-013',state});
 assert.equal(retry.ok,true,JSON.stringify(retry.errors));
 assert.equal(retry.duplicates.length,11);
 assert.deepEqual({events:state.events.size,corrections:state.lastCorrectionRevision,watermark:state.lastWatermark},before);
});

test('replay pages enforce fixed until, progress and size limits',()=>{
 for(const item of F.ABNORMAL_PAGES){
  const result=validateReplayPage(item.value,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,after:item.after,until:item.until,limit:item.limit??1000});
  assert.ok(codes(result).includes(item.expected),item.id+' expected '+item.expected+' got '+codes(result));
 }
 const empty=validateReplayPage(F.DEMO_EMPTY_PAGE.value,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,after:'c-013',until:'c-013',limit:1});
 assert.equal(empty.ok,true,JSON.stringify(empty.errors));
 const large=F.makeLargePage();
 const oversized=validateReplayPage(large,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,after:'c-000',until:large.events[0].cursor});
 assert.ok(codes(oversized).includes('event_too_large'),JSON.stringify(codes(oversized)));
 const wide=F.makeWidePage();
 const pageTooLarge=validateReplayPage(wide,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,after:'c-000',until:wide.events[wide.events.length-1].cursor});
 assert.ok(codes(pageTooLarge).includes('page_too_large'),JSON.stringify(codes(pageTooLarge)));
 assert.deepEqual(pageTooLarge.applied,[]);
 assert.equal(FAILURES.page_too_large,'retry_smaller');
});

test('the SSE parser handles chunking, CRLF, multi-line data and incomplete blocks',()=>{
 const whole=parseSseText(F.DEMO_SSE);
 assert.equal(whole.error,null);
 assert.equal(whole.frames.length,5);
 assert.equal(whole.frames.filter(frame=>frame.heartbeat).length,2);
 const correction=whole.frames.find(frame=>frame.id==='c-012');
 assert.ok(correction.data.includes('\n'));
 assert.equal(JSON.parse(correction.data).eventId,'e-012');
 const parser=createSseParser();
 const chunked=[];
 for(const character of F.DEMO_SSE)chunked.push(...parser.push(character).frames);
 chunked.push(...parser.end().frames);
 assert.deepEqual(chunked.map(frame=>frame.id??'heartbeat'),whole.frames.map(frame=>frame.id??'heartbeat'));
 for(const text of [F.DEMO_SSE.replaceAll('\r\n','\n'),F.DEMO_SSE.replaceAll('\r\n','\r')]){
  assert.equal(parseSseText(text).frames.length,5);
 }
 const incomplete=parseSseText('data: {"a":1}\n');
 assert.equal(incomplete.frames.length,0);
 assert.equal(incomplete.incomplete,true);
 const oversizedFrame=createSseParser().push(F.makeOversizedSseFrame());
 assert.equal(oversizedFrame.error?.code,'sse_frame_too_large');
});

test('SSE ids must match cursors and terminal frames must not advance them',()=>{
 for(const item of F.ABNORMAL_SSE){
  const result=validateSseFrame(item.frame,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM});
  assert.ok(codes(result).includes(item.expected),item.id+' expected '+item.expected+' got '+codes(result));
 }
 const terminal=parseSseText(F.DEMO_TERMINAL_SSE).frames[0];
 assert.equal(terminal.event,'terminal');
 assert.equal(terminal.id,null);
 const result=validateSseFrame(terminal,{});
 assert.equal(result.ok,true,JSON.stringify(result.errors));
 assert.equal(result.heartbeat,undefined);
});

test('live frames apply in order and a duplicate watermark changes nothing',()=>{
 const state=seedStateFromSnapshot(createStreamState(),F.DEMO_SNAPSHOT);
 const page=validateReplayPage(F.DEMO_PAGES[0].value,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,after:'c-000',until:'c-013',state});
 assert.equal(page.ok,true);
 const parsed=parseSseText(F.DEMO_SSE);
 let duplicates=0,applied=0;
 for(const frame of parsed.frames){
  const result=validateSseFrame(frame,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,capabilities:F.DEMO_SNAPSHOT.capabilities,state});
  assert.equal(result.ok,true,JSON.stringify(result.errors));
  if(result.heartbeat)continue;
  if(result.duplicate){duplicates++;continue;}
  applyEvent(state,result.event);
  applied++;
 }
 assert.equal(duplicates,1);
 assert.equal(applied,2);
 assert.equal(state.lastCorrectionRevision,1);
 assert.equal(state.records.get('p-2').visibility,'hidden');
});

test('a new stream generation invalidates the old cursor and reports recovery',()=>{
 const snapshot=validateSnapshot(F.NEXT_SNAPSHOT,{expectSourceId:F.SOURCE,expectStreamId:F.NEXT_STREAM});
 assert.equal(snapshot.ok,true,JSON.stringify(snapshot.errors));
 const page=validateReplayPage(F.DEMO_PAGES[1].value,{sourceId:F.SOURCE,streamId:F.NEXT_STREAM,after:'c-011',until:'c-013'});
 assert.ok(codes(page).includes('stream_changed'));
 assert.ok(F.NEXT_EVENTS.every(event=>event.streamId===F.NEXT_STREAM));
 const expired=validatePlatformError(F.ERROR_FIXTURES.cursorExpired.body,{status:410});
 assert.equal(expired.ok,true,JSON.stringify(expired.errors));
 assert.ok(codes(validatePlatformError({error:'cursor_expired'},{status:410})).includes('invalid_error_body'));
 assert.ok(codes(validatePlatformError({error:'cursor_expired'},{status:400})).includes('invalid_error_body'));
});

test('public discussion responses never expose internal or revoked content',()=>{
 const result=validateDiscussion(F.DEMO_DISCUSSION,{...F.DEMO_DISCUSSION_QUERY,topicId:'transit',allowedRecordIds:F.ALLOWED_RECORDS.transit});
 assert.equal(result.ok,true,JSON.stringify(result.errors));
 assert.equal(result.count,3);
 const walk=records=>records.flatMap(record=>[record,...walk(record.comments??[]),...walk(record.replies??[])]);
 for(const record of walk(F.DEMO_DISCUSSION.posts)){
  assert.equal(record.metrics.impressions,undefined);
  assert.equal(record.metrics.position,undefined);
 }
 for(const item of F.ABNORMAL_DISCUSSIONS){
  const checked=validateDiscussion(item.value,{topicId:'transit',...F.DEMO_DISCUSSION_QUERY,...(item.ctx??{})});
  assert.ok(codes(checked).includes(item.expected),item.id+' expected '+item.expected+' got '+codes(checked));
 }
 const revoked=validateDiscussion(F.HOUSING_DISCUSSION_REVOKED,{topicId:'housing',from:F.T0,to:F.T0+3600000,revokedRecordIds:['p-2'],allowedRecordIds:F.ALLOWED_RECORDS.housingRevoked});
 assert.equal(revoked.ok,true,JSON.stringify(revoked.errors));
 assert.equal(FAILURES.internal_metric_leaked,'stop');
 assert.equal(FAILURES.revoked_content_visible,'stop');
});

test('undeclared capabilities, unknown metrics and bad fields are rejected',()=>{
 const views=validateEvent(F.buildEvent(202,F.T0+1800,'interaction.delta',{topicId:'transit',recordId:'p-1',layer:'post',viewpointId:null,emotionId:null,metric:'views',delta:1}),{capabilities:{metrics:['likes'],discussion:true}});
 assert.ok(codes(views).includes('metric_not_declared'),JSON.stringify(views.errors));
 const shares=validateEvent(F.buildEvent(203,F.T0,'interaction.delta',{topicId:'transit',recordId:'p-1',layer:'post',viewpointId:null,emotionId:null,metric:'shares',delta:1}),{});
 assert.ok(codes(shares).includes('invalid_field'));
 const badDelta=validateEvent(F.buildEvent(204,F.T0,'interaction.delta',{topicId:'transit',recordId:'p-1',layer:'post',viewpointId:null,emotionId:null,metric:'likes',delta:0}),{});
 assert.ok(codes(badDelta).includes('invalid_field'));
 for(const item of F.ABNORMAL_EVENTS){
  const state=item.setup?stateWith(item.setup):createStreamState();
  const result=validateEvent(item.value,{...item.ctx,state});
  assert.ok(codes(result).includes(item.expected),item.id+' expected '+item.expected+' got '+codes(result));
 }
});

test('three-layer publications keep their parent structure',()=>{
 const state=createStreamState();
 const result=validateEventBatch(F.DEMO_EVENTS.slice(0,7),{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.equal(result.ok,true,JSON.stringify(result.errors));
 assert.equal(state.records.get('c-1').parentId,'p-1');
 assert.equal(state.records.get('r-1').layer,'reply');
 const underPost=validateEvent(F.buildEvent(300,F.T0,'record.published',{topicId:'transit',recordId:'r-x',layer:'reply',parentId:'p-1',viewpointId:null,emotionId:null}),{state});
 assert.ok(codes(underPost).includes('parent_layer_invalid'));
});

test('request boundaries reject mismatched after/Last-Event-ID and oversized pages',()=>{
 const agreement=validateSseQuery({after:'c-011',lastEventId:'c-011'});
 assert.equal(agreement.ok,true,JSON.stringify(agreement.errors));
 assert.equal(agreement.params.after,'c-011');
 assert.equal(validateSseQuery({lastEventId:'c-011'}).ok,true);
 assert.ok(codes(validateSseQuery({after:'c-011',lastEventId:'c-012'})).includes('invalid_request'));
 assert.ok(codes(validateSseQuery({})).includes('invalid_request'));
 const replay=validateReplayQuery({after:'c-000',until:'c-013'});
 assert.equal(replay.ok,true);
 assert.equal(replay.params.limit,1000);
 assert.ok(codes(validateReplayQuery({after:'c-000'})).includes('invalid_request'));
 assert.ok(codes(validateReplayQuery({after:'c-000',until:'c-013',limit:1001})).includes('invalid_request'));
 assert.equal(FAILURES.invalid_request,'request');
});

test('restartAfter must precede pending events in the snapshot range',()=>{
 assert.equal(validateRestartPoint(F.DEMO_SNAPSHOT,F.DEMO_PAGES[0].value.events).ok,true);
 const late={...F.DEMO_SNAPSHOT,recovery:{...F.DEMO_SNAPSHOT.recovery,restartAfter:'c-012'}};
 const result=validateRestartPoint(late,F.DEMO_PAGES[0].value.events);
 assert.ok(codes(result).includes('restart_after_too_late'),JSON.stringify(result.errors));
});

test('cursor progress is checked only when cursors are comparable',()=>{
 assert.equal(compareCursor('c-002','c-011'),-1);
 assert.equal(compareCursor('c-011','c-011'),0);
 assert.equal(compareCursor('c-2-001','c-2-000'),1);
 assert.equal(compareCursor('abc','abd'),null);
 const state=createStreamState();
 const result=validateEventBatch([
  {...F.DEMO_EVENTS[2],cursor:'alpha',eventId:'x-1'},
  {...F.DEMO_EVENTS[2],cursor:'beta',eventId:'x-2'}
 ],{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.equal(result.ok,true,JSON.stringify(result.errors));
 assert.ok(result.warnings.some(warning=>warning.code==='cursor_regressed'));
});

function stateWith(events){
 const state=createStreamState();
 const result=validateEventBatch(events,{sourceId:F.SOURCE,streamId:F.DEMO_STREAM,state});
 assert.equal(result.ok,true,JSON.stringify(result.errors));
 return state;
}

function sendJson(res,status,body){
 if(res.writableEnded)return;
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
 res.end(JSON.stringify(body));
}

async function startFakeSource(options={}){
 const sockets=new Set();
 const server=http.createServer((req,res)=>{
  res.on('error',()=>{});
  handle(req,res,options).catch(error=>{
   if(!res.headersSent)sendJson(res,500,{error:String(error?.message||error)});
   else res.destroy();
  });
 });
 server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 return {
  base:'http://127.0.0.1:'+server.address().port,
  async close(){
   for(const socket of sockets)socket.destroy();
   await new Promise(resolve=>server.close(resolve));
  }
 };
}

async function handle(req,res,options){
 const url=new URL(req.url,'http://localhost');
 const authorized=req.headers.authorization==='Bearer test-token';
 if(url.pathname==='/v1/snapshot'){
  if(!authorized)return sendJson(res,401,{error:'unauthorized'});
  const snapshot={...F.DEMO_SNAPSHOT};
  if(options.liveOnly)delete snapshot.recovery;
  if(options.brokenSnapshot)snapshot.contractVersion=2;
  return sendJson(res,200,snapshot);
 }
 if(!authorized)return sendJson(res,401,{error:'unauthorized'});
 if(url.pathname==='/v1/replay'){
  if(options.liveOnly)return sendJson(res,404,{error:'not_found'});
  const after=url.searchParams.get('after'),until=url.searchParams.get('until');
  const limit=Number(url.searchParams.get('limit')??1000);
  if(!after||!until||!Number.isSafeInteger(limit)||limit<1||limit>1000)return sendJson(res,400,{error:'invalid_request'});
  const events=F.DEMO_EVENTS.filter(event=>{
   const lower=compareCursor(event.cursor,after),upper=compareCursor(event.cursor,until);
   return lower===1&&upper!==null&&upper<=0;
  }).slice(0,limit);
  const next=events.length?events[events.length-1].cursor:after;
  return sendJson(res,200,{contractVersion:1,sourceId:F.SOURCE,streamId:F.DEMO_STREAM,events,nextCursor:next,done:next===until});
 }
 if(url.pathname==='/v1/events'){
  const after=url.searchParams.get('after');
  const lastEventId=req.headers['last-event-id'];
  if(after&&lastEventId&&after!==lastEventId)return sendJson(res,400,{error:'invalid_request'});
  if(!after&&!lastEventId)return sendJson(res,400,{error:'invalid_request'});
  res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store'});
  res.write(': heartbeat\n\n');
  res.write('id: '+F.DEMO_EVENTS[11].cursor+'\ndata: '+JSON.stringify(F.DEMO_EVENTS[11])+'\n\n');
  res.write(': heartbeat\n\n');
  req.on('close',()=>{if(!res.writableEnded)res.end();});
  return;
 }
 if(url.pathname==='/v1/topics/transit/discussion'){
  if(url.searchParams.get('cursor'))return sendJson(res,400,{error:'invalid_cursor'});
  return sendJson(res,200,F.DEMO_DISCUSSION);
 }
 if(url.pathname.startsWith('/v1/topics/'))return sendJson(res,404,{error:'topic_not_found'});
 return sendJson(res,404,{error:'not_found'});
}

test('the contract runner walks snapshot, replay, SSE and discussion end to end',{timeout:30000},async t=>{
 const source=await startFakeSource();
 t.after(()=>source.close());
 const checks=await runSourceContract({baseUrl:source.base,token:'test-token',liveMs:600,timeoutMs:3000});
 assert.equal(checks.filter(check=>!check.ok).length,0,failureText(checks));
 const ids=new Set(checks.map(check=>check.id));
 for(const id of ['source:auth','source:snapshot','source:replay','source:restart-point','source:sse','source:sse-id-conflict','source:discussion','source:discussion-not-found','source:discussion-cursor']){
  assert.ok(ids.has(id),'missing check '+id);
 }
});

test('a broken adapter fails the contract with a reason instead of throwing',{timeout:30000},async t=>{
 const source=await startFakeSource({brokenSnapshot:true});
 t.after(()=>source.close());
 const checks=await runSourceContract({baseUrl:source.base,token:'test-token',liveMs:300,timeoutMs:2000});
 const snapshot=checks.find(check=>check.id==='source:snapshot');
 assert.equal(snapshot.ok,false);
 assert.match(snapshot.error,/contract_version_unsupported/);
 assert.ok(checks.some(check=>check.id==='source:replay'&&!check.ok));
});

test('the live-only adapter contract accepts a snapshot without recovery and requires no replay endpoint',{timeout:30000},async t=>{
 const source=await startFakeSource({liveOnly:true});
 t.after(()=>source.close());
 const checks=await runSourceContract({baseUrl:source.base,token:'test-token',liveMs:600,timeoutMs:3000,requireReplay:false});
 assert.equal(checks.filter(check=>!check.ok).length,0,failureText(checks));
 assert.equal(checks.find(check=>check.id==='source:replay').detail.skipped,true);
});

test('the contract CLI reports fixture results',{timeout:30000},async()=>{
 const script=fileURLToPath(new URL('../scripts/v1-contract.mjs',import.meta.url));
 const child=spawn(process.execPath,[script,'--fixtures-only','--json'],{stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';
 child.stdout.setEncoding('utf8');
 child.stderr.setEncoding('utf8');
 child.stdout.on('data',chunk=>{stdout+=chunk;});
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 const [code]=await once(child,'exit');
 assert.equal(code,0,stderr||stdout.slice(-800));
 const report=JSON.parse(stdout);
 assert.equal(report.ok,true);
 assert.ok(report.checks.length>=15);
 assert.ok(report.checks.every(check=>check.id.startsWith('fixture:')));
});

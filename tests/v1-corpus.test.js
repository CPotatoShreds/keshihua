import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {buildV1Corpus} from '../corpus/v1/generate.js';
import {openArchive,cursorFor} from '../corpus/v1/archive.js';
import {createDemoSource} from '../corpus/v1/serve.js';
import {createSseParser} from '../shared/v1/sse.js';
import {
 createStreamState,
 validateDiscussion,
 validateEventBatch,
 validateReplayPage,
 validateSnapshot,
 validateSseFrame
} from '../shared/v1/contract.js';

const ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-corpus-'));
const MANIFEST=buildV1Corpus({out:path.join(ROOT,'main'),seed:'contract',start:1795910400000,days:1,total:1200,topicCount:2});
const TOKEN='demo';
const HEADERS={Authorization:'Bearer '+TOKEN};

test.after(()=>fs.rmSync(ROOT,{recursive:true,force:true,maxRetries:5,retryDelay:100}));

function url(base,route){return base+route;}

async function json(base,route,headers=HEADERS){
 const response=await fetch(url(base,route),{headers});
 return {status:response.status,body:await response.json()};
}

async function readFrames(base,after,{count=5,ms=2500}={}){
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),ms);
 const parser=createSseParser();
 const frames=[];
 try{
  const response=await fetch(url(base,'/v1/events?after='+encodeURIComponent(after)),{headers:HEADERS,signal:controller.signal});
  assert.equal(response.status,200);
  const reader=response.body.getReader();
  try{
   while(frames.filter(frame=>!frame.heartbeat).length<count){
    const {value,done}=await reader.read();
    if(done)break;
    frames.push(...parser.push(value).frames);
   }
  }finally{
   reader.cancel().catch(()=>{});
  }
 }catch(error){
  if(!controller.signal.aborted)throw error;
 }finally{
  clearTimeout(timer);
 }
 return frames;
}

function walk(records,visit){
 for(const record of records){
  visit(record);
  walk(record.comments??[],visit);
  walk(record.replies??[],visit);
 }
}

test('the same seed and start rebuild identical events and records',()=>{
 const second=path.join(ROOT,'second');
 const rebuilt=buildV1Corpus({out:second,seed:'contract',start:1795910400000,days:1,total:1200,topicCount:2});
 assert.deepEqual(rebuilt.stats,MANIFEST.stats);
 assert.deepEqual(rebuilt.topics,MANIFEST.topics);
 assert.equal(new Set(MANIFEST.topics.map(topic=>topic.title)).size,MANIFEST.topics.length);
 for(const topic of MANIFEST.topics){
  assert.ok(topic.title.startsWith(topic.tags[0]));
  assert.equal(topic.viewpoints.length,4);
  const file='discussion/'+topic.topicId+'.ndjson';
  const original=fs.readFileSync(path.join(ROOT,'main',file),'utf8');
  assert.equal(fs.readFileSync(path.join(second,file),'utf8'),original);
  assert.ok(new Set(original.trim().split('\n').map(line=>JSON.parse(line).text)).size>100);
 }
 assert.equal(
  fs.readFileSync(path.join(ROOT,'main','events','part-000.ndjson'),'utf8'),
  fs.readFileSync(path.join(second,'events','part-000.ndjson'),'utf8')
 );
 assert.equal(MANIFEST.stats.records,1200);
 assert.ok(MANIFEST.stats.posts>=4);
 assert.ok(MANIFEST.stats.comments>0);
 assert.ok(MANIFEST.stats.replies>0);
});

test('calibrated interaction increments match the totals on synthetic posts',()=>{
 const topic=MANIFEST.topics[0];
 const posts=fs.readFileSync(path.join(ROOT,'main','discussion',topic.topicId+'.ndjson'),'utf8').trim().split('\n')
  .map(JSON.parse).filter(record=>record.layer==='post');
 const totals=new Map(posts.map(post=>[post.recordId,{views:0,likes:0,reposts:0}]));
 for(const line of fs.readFileSync(path.join(ROOT,'main','events','part-000.ndjson'),'utf8').trim().split('\n')){
  const event=JSON.parse(line),metrics=totals.get(event.data.recordId);
  if((event.type==='record.published'||event.type==='interaction.delta')&&event.data.topicId===topic.topicId){
   assert.ok(event.occurredAt<topic.closedAt,'ordinary activity ends before the topic closes');
  }
  if(event.type==='interaction.delta'&&metrics)metrics[event.data.metric]+=event.data.delta;
 }
 assert.ok(Math.max(...posts.map(post=>post.metrics.views))>20000);
 for(const {recordId,metrics} of posts){
  const {views,likes,reposts}=metrics;
  assert.deepEqual(totals.get(recordId),{views,likes,reposts});
 }
});

test('the demo source serves a valid snapshot, bounded replay pages and an empty terminal page',async t=>{
 const source=createDemoSource({dir:path.join(ROOT,'main'),port:0,token:TOKEN,initialRatio:.95,speed:200});
 const port=await source.listen();
 t.after(()=>source.close());
 const base='http://127.0.0.1:'+port;
 const unauthenticated=await fetch(url(base,'/v1/snapshot'));
 assert.equal(unauthenticated.status,401);
 assert.equal((await unauthenticated.json()).error,'unauthorized');
 const {status,body:snapshot}=await json(base,'/v1/snapshot');
 assert.equal(status,200);
 const snapshotCheck=validateSnapshot(snapshot);
 assert.equal(snapshotCheck.ok,true,JSON.stringify(snapshotCheck.errors));
 assert.ok(snapshot.topics.length>=2);
 assert.ok(snapshot.recovery.earliestAfter);
 const state=createStreamState();
 let after=snapshot.recovery.earliestAfter,pages=0,events=0;
 while(pages<40){
  const page=await json(base,'/v1/replay?after='+encodeURIComponent(after)+'&until='+encodeURIComponent(snapshot.cursor)+'&limit=200');
  assert.equal(page.status,200);
  const check=validateReplayPage(page.body,{
   sourceId:snapshot.sourceId,streamId:snapshot.streamId,after,until:snapshot.cursor,limit:200,state,
   capabilities:snapshot.capabilities
  });
  assert.equal(check.ok,true,JSON.stringify(check.errors));
  events+=page.body.events.length;
  pages++;
  if(page.body.done)break;
  after=page.body.nextCursor;
 }
 assert.ok(pages>0);
 assert.ok(events>0);
 assert.equal(pages<40,true,'replay should finish');
 const empty=await json(base,'/v1/replay?after='+encodeURIComponent(snapshot.cursor)+'&until='+encodeURIComponent(snapshot.cursor)+'&limit=10');
 assert.equal(empty.status,200);
 assert.deepEqual(empty.body.events,[]);
 assert.equal(empty.body.done,true);
 assert.equal(empty.body.nextCursor,snapshot.cursor);
 const invalid=await json(base,'/v1/replay?after='+encodeURIComponent(snapshot.cursor)+'&until='+encodeURIComponent(snapshot.cursor)+'&limit=10000');
 assert.equal(invalid.status,400);
});

test('SSE frames carry the cursor as id and validate against the shared contract',async t=>{
 const source=createDemoSource({dir:path.join(ROOT,'main'),port:0,token:TOKEN,startAt:MANIFEST.windowEnd-60_000,speed:200});
 const port=await source.listen();
 t.after(()=>source.close());
 const base='http://127.0.0.1:'+port;
 const {body:snapshot}=await json(base,'/v1/snapshot');
 const frames=await readFrames(base,snapshot.cursor,{count:1,ms:2500});
 const messages=frames.filter(frame=>!frame.heartbeat);
 assert.ok(messages.length>=1);
 const state=createStreamState();
 for(const frame of messages.slice(0,4)){
  const check=validateSseFrame(frame,{sourceId:snapshot.sourceId,streamId:snapshot.streamId,capabilities:snapshot.capabilities,state});
  assert.equal(check.ok,true,JSON.stringify(check.errors));
  assert.equal(frame.id,JSON.parse(frame.data).cursor);
 }
});

test('the demo holds its start fence for preparation and advances the same snapshot and replay horizon for every client',async t=>{
 let elapsed=0;
 const initial=MANIFEST.windowStart+2*3600000;
 const source=createDemoSource({dir:path.join(ROOT,'main'),port:0,token:TOKEN,startAt:initial,now:()=>elapsed});
 const port=await source.listen();
 t.after(()=>source.close());
 const base='http://127.0.0.1:'+port;
 const {body:before}=await json(base,'/v1/snapshot');
 elapsed=5*60000;
 assert.equal((await json(base,'/health')).body.simulatedAt,initial);
 assert.equal((await json(base,'/v1/snapshot')).body.cursor,before.cursor);
 const controller=new AbortController();
 t.after(()=>controller.abort());
 const query='/v1/events?after='+encodeURIComponent(before.cursor);
 const stream=await fetch(base+query,{headers:HEADERS,signal:controller.signal});
 assert.equal(stream.status,200);
 elapsed+=11*60000;
 const {body:after}=await json(base,'/v1/snapshot');
 assert.ok(after.confirmedThrough>before.confirmedThrough);
 assert.notEqual(after.cursor,before.cursor);
 const page=await json(base,'/v1/replay?after='+encodeURIComponent(before.cursor)+'&until='+encodeURIComponent(after.cursor)+'&limit=1000');
 assert.equal(page.status,200);
 assert.equal(page.body.done,true);
 assert.ok(page.body.events.length>0);
 const frames=await readFrames(base,before.cursor,{count:1,ms:1000});
 assert.equal(frames[0]?.id,page.body.events[0].cursor);
 assert.equal((await json(base,'/v1/snapshot')).body.cursor,after.cursor);
 controller.abort();
});

test('a frozen archive exposes its final watermark while preserving replay from the origin',async t=>{
 const source=createDemoSource({dir:path.join(ROOT,'main'),port:0,token:TOKEN,startAt:MANIFEST.windowEnd,includeStart:true,now:()=>0});
 const port=await source.listen();
 t.after(()=>source.close());
 const base='http://127.0.0.1:'+port;
 const {body:snapshot}=await json(base,'/v1/snapshot');
 assert.equal(snapshot.confirmedThrough,MANIFEST.windowEnd);
 assert.equal(snapshot.recovery.originComplete,true);
 const route='/v1/replay?after='+encodeURIComponent(snapshot.recovery.earliestAfter)+'&until='+encodeURIComponent(snapshot.cursor)+'&limit=10';
 const page=await json(base,route);
 assert.equal(page.status,200);
 assert.ok(page.body.events[0].occurredAt<MANIFEST.windowEnd);
});

test('discussion pages bind their cursor to the query and hide revoked records',async t=>{
 const source=createDemoSource({dir:path.join(ROOT,'main'),port:0,token:TOKEN,initialRatio:.8});
 const port=await source.listen();
 t.after(()=>source.close());
 const base='http://127.0.0.1:'+port;
 const {body:snapshot}=await json(base,'/v1/snapshot');
 const topic=snapshot.topics[0];
 const route='/v1/topics/'+encodeURIComponent(topic.topicId)+'/discussion?from='+MANIFEST.windowStart+'&to='+MANIFEST.windowEnd+'&sort=time&limit=3';
 const first=await json(base,route);
 assert.equal(first.status,200);
 const check=validateDiscussion(first.body,{topicId:topic.topicId,from:MANIFEST.windowStart,to:MANIFEST.windowEnd,sort:'time',limit:3});
 assert.equal(check.ok,true,JSON.stringify(check.errors));
 assert.ok(first.body.posts.length<=3);
 assert.ok(first.body.totalPosts>=first.body.posts.length);
 if(first.body.nextCursor){
  const next=await json(base,route+'&cursor='+encodeURIComponent(first.body.nextCursor));
  assert.equal(next.status,200);
  const nextCheck=validateDiscussion(next.body,{topicId:topic.topicId,from:MANIFEST.windowStart,to:MANIFEST.windowEnd,sort:'time',limit:3,cursor:first.body.nextCursor});
  assert.equal(nextCheck.ok,true,JSON.stringify(nextCheck.errors));
  const mismatch=await json(base,'/v1/topics/'+encodeURIComponent(topic.topicId)+'/discussion?from='+(MANIFEST.windowStart+1)+'&to='+MANIFEST.windowEnd+'&sort=time&limit=3&cursor='+encodeURIComponent(first.body.nextCursor));
  assert.equal(mismatch.status,400);
  assert.equal(mismatch.body.error,'invalid_cursor');
 }
 const missing=await json(base,'/v1/topics/no-such-topic/discussion?from='+MANIFEST.windowStart+'&to='+MANIFEST.windowEnd);
 assert.equal(missing.status,404);
 assert.equal(missing.body.error,'topic_not_found');
 const archive=openArchive(path.join(ROOT,'main'));
 try{
  const revokedId=MANIFEST.revokedRecordIds[0];
  assert.ok(revokedId);
  let root=null;
  for(const entry of MANIFEST.topics){
   const records=archive.recordsFor(entry.topicId)??[];
   const revoked=records.find(record=>record.recordId===revokedId);
   if(revoked){root=records.find(record=>record.recordId===revoked.rootId);break;}
  }
  assert.ok(root);
  const narrow=await json(base,'/v1/topics/'+encodeURIComponent(root.topicId)+'/discussion?from='+root.occurredAt+'&to='+root.occurredAt+'&sort=time&limit=40');
  assert.equal(narrow.status,200);
  const seen=[];
  walk(narrow.body.posts,record=>seen.push(record.recordId));
  assert.equal(seen.includes(revokedId),false,'revoked record must not be public');
 }finally{archive.close();}
});

test('control can seek generations, expire cursors and retract records',async t=>{
 const source=createDemoSource({dir:path.join(ROOT,'main'),port:0,token:TOKEN,initialRatio:.9});
 const port=await source.listen();
 t.after(()=>source.close());
 const base='http://127.0.0.1:'+port;
 const before=await json(base,'/v1/snapshot');
 const seek=await fetch(url(base,'/control'),{
  method:'POST',headers:{...HEADERS,'Content-Type':'application/json'},
  body:JSON.stringify({seekIndex:100,paused:true})
 });
 assert.equal(seek.status,200);
 const seekBody=await seek.json();
 assert.equal(seekBody.generation,2);
 assert.equal(seekBody.streamId,'demo-run-2');
 const after=await json(base,'/v1/snapshot');
 assert.equal(after.body.streamId,'demo-run-2');
 assert.equal(after.body.cursor,cursorFor(2,100));
 assert.equal(after.body.recovery.earliestAfter,cursorFor(2,100));
 const oldCursor=await json(base,'/v1/replay?after='+encodeURIComponent(before.body.cursor)+'&until='+encodeURIComponent(before.body.cursor)+'&limit=10');
 assert.equal(oldCursor.status,409);
 assert.equal(oldCursor.body.error,'stream_changed');
 const expired=await json(base,'/v1/replay?after='+encodeURIComponent(cursorFor(2,1))+'&until='+encodeURIComponent(after.body.cursor)+'&limit=10');
 assert.equal(expired.status,410);
 assert.equal(expired.body.error,'cursor_expired');
 assert.ok(expired.body.earliestAfter);
 const expire=await fetch(url(base,'/control'),{
  method:'POST',headers:{...HEADERS,'Content-Type':'application/json'},
  body:JSON.stringify({expire:true})
 });
 assert.equal(expire.status,200);
 const expiredAgain=await json(base,'/v1/replay?after='+encodeURIComponent(cursorFor(2,100))+'&until='+encodeURIComponent(after.body.cursor)+'&limit=10');
 assert.equal(expiredAgain.status,200);
 const archive=openArchive(path.join(ROOT,'main'));
 let target=null;
 try{
  const records=archive.recordsFor(MANIFEST.topics[0].topicId)??[];
  target=records.find(record=>record.layer==='post'&&!record.revoked);
 }finally{archive.close();}
 assert.ok(target);
 const retract=await fetch(url(base,'/control'),{
  method:'POST',headers:{...HEADERS,'Content-Type':'application/json'},
  body:JSON.stringify({retract:target.recordId})
 });
 assert.equal(retract.status,200);
 const afterRetract=await json(base,'/v1/topics/'+encodeURIComponent(target.topicId)+'/discussion?from='+target.occurredAt+'&to='+target.occurredAt+'&sort=time&limit=40');
 assert.equal(afterRetract.status,200);
 const postIds=[];
 walk(afterRetract.body.posts,record=>postIds.push(record.recordId));
 assert.equal(postIds.includes(target.recordId),false);
});

test('control corrections and duplicates reach the live SSE stream',async t=>{
 const source=createDemoSource({dir:path.join(ROOT,'main'),port:0,token:TOKEN,initialRatio:1,speed:200});
 const port=await source.listen();
 t.after(()=>source.close());
 const base='http://127.0.0.1:'+port;
 const {body:snapshot}=await json(base,'/v1/snapshot');
 const topic=snapshot.topics[0];
 const correction=await fetch(url(base,'/control'),{
  method:'POST',headers:{...HEADERS,'Content-Type':'application/json'},
  body:JSON.stringify({correct:{effectiveAt:snapshot.confirmedThrough??MANIFEST.windowStart,topicId:topic.topicId,metric:'likes',delta:-1,viewpointId:topic.viewpoints[0]?.id??null,emotionId:'e05'}})
 });
 assert.equal(correction.status,200);
 const frames=await readFrames(base,snapshot.cursor,{count:3,ms:2500});
 const messages=frames.filter(frame=>!frame.heartbeat);
 const correctionFrame=messages.find(frame=>JSON.parse(frame.data).type==='metric.corrected');
 assert.ok(correctionFrame,'a live correction should be delivered');
 const state=createStreamState();
 const check=validateSseFrame(correctionFrame,{sourceId:snapshot.sourceId,streamId:snapshot.streamId,capabilities:snapshot.capabilities,state});
 assert.equal(check.ok,true,JSON.stringify(check.errors));
 assert.ok(JSON.parse(correctionFrame.data).data.changes.length>0);
 const valid=validateEventBatch([JSON.parse(correctionFrame.data)],{sourceId:snapshot.sourceId,streamId:snapshot.streamId});
 assert.equal(valid.ok,true,JSON.stringify(valid.errors));
});

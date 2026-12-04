import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {openStore} from '../server/v1/store-client.js';
import {stableStringify,validateEventBatch} from '../shared/v1/contract.js';
import {DEMO_EVENTS,DEMO_PAGES,DEMO_STREAM,MINIMAL_CASE,SOURCE,T0} from '../shared/v1/fixtures.js';

const MINUTE=60000;
const SEGMENT_START=T0-1000;

async function withStore(fn,options={}){
 const dir=options.dir??fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-store-'));
 const store=await openStore({stateDir:dir,inline:options.inline??true,retention:options.retention,budgetBytes:options.budgetBytes});
 try{
  return await fn(store,dir);
 }finally{
  await store.close();
  if(!options.dir)fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
}

function validate(events,state){
 const result=validateEventBatch(events,{sourceId:SOURCE,streamId:DEMO_STREAM,state});
 assert.equal(result.ok,true,JSON.stringify(result.errors));
 return result;
}

async function openMinimal(store,{confirm=true}={}){
 await store.beginSegment({sourceId:SOURCE,streamId:DEMO_STREAM,cursor:'c-000',confirmedThrough:SEGMENT_START});
 validate(MINIMAL_CASE.events);
 await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-000',events:MINIMAL_CASE.events});
 if(confirm){
  await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-004',events:[MINIMAL_CASE.correction]});
  await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-005',events:[MINIMAL_CASE.laterWatermark]});
 }
}

test('the minimal numeric case keeps original and latest revisions',async()=>{
 await withStore(async store=>{
  await openMinimal(store,{confirm:false});
  const original=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0,revision:'original'});
  assert.equal(original.available,true);
  assert.equal(original.heat,360);
  assert.equal(original.viewpoint.increase,360);
  assert.equal(original.emotion.e05,360);
  assert.equal(original.publications,1);
  const latest=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0,revision:'latest'});
  assert.equal(latest.heat,360);
  await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-004',events:[MINIMAL_CASE.correction]});
  const originalAfter=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0,revision:'original'});
  const latestAfter=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0,revision:'latest'});
  assert.equal(originalAfter.heat,360,'original keeps the first sealed value');
  assert.equal(latestAfter.heat,330,'latest includes the correction');
  const numeric=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0,revision:1});
  assert.equal(numeric.heat,330,'revision 1 includes the first correction');
  await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-005',events:[MINIMAL_CASE.laterWatermark]});
  const originalHalf=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0+30*MINUTE,revision:'original'});
  const latestHalf=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0+30*MINUTE,revision:'latest'});
  assert.equal(originalHalf.heat,180);
  assert.equal(latestHalf.heat,165);
  const range=await store.readRange({topicId:MINIMAL_CASE.topicId,from:T0,to:T0+30*MINUTE,step:10*MINUTE,revision:'latest'});
  assert.deepEqual(range.times,[T0,T0+10*MINUTE,T0+20*MINUTE,T0+30*MINUTE]);
  assert.equal(range.series[0],330);
  assert.equal(range.series.at(-1),165);
 });
});

test('a correction that arrives before the first seal is part of the original',async()=>{
 await withStore(async store=>{
  await store.beginSegment({sourceId:SOURCE,streamId:DEMO_STREAM,cursor:'c-000',confirmedThrough:SEGMENT_START});
  await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-000',events:[
   ...MINIMAL_CASE.events.slice(0,3),
   MINIMAL_CASE.correction,
   {...MINIMAL_CASE.laterWatermark,eventId:'e-600',cursor:'c-600',occurredAt:T0+30*MINUTE+100}
  ]});
  const original=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0+30*MINUTE,revision:'original'});
  const latest=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0+30*MINUTE,revision:'latest'});
  assert.equal(original.heat,165);
  assert.equal(latest.heat,165);
 });
});

test('the eleventh topic earns a durable admission at an exact second between trend samples',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-admissions-'));
 let sequence=0;
 const event=(type,occurredAt,data)=>({eventId:'rank-'+(++sequence),cursor:'rank-'+sequence,type,occurredAt,data});
 const activity=(topicId,time,delta)=>event('interaction.delta',time,{topicId,layer:'post',metric:'likes',delta});
 const watermark=time=>event('stream.watermark',time,{confirmedThrough:time});
 const incumbents=Array.from({length:10},(_,i)=>'incumbent-'+i);
 try{
  await withStore(async store=>{
   await store.beginSegment({sourceId:SOURCE,streamId:DEMO_STREAM,confirmedThrough:T0-1000});
   const apply=events=>store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,events});
   await apply([...incumbents.map(id=>activity(id,T0,100)),activity('newcomer',T0+500,10),watermark(T0+1000)]);
   assert.deepEqual((await store.readOverviewAdmissions({at:T0+1000})).map(({id})=>id),incumbents);
   const through=T0+10*MINUTE;
   await apply([activity('newcomer',T0+1400,200),...incumbents.map(id=>activity(id,T0+2500,400)),watermark(through)]);
   const admitted=await store.readOverviewAdmissions({at:through});
   const newcomer=await store.readPoint({topicId:'newcomer',at:through});
   const incumbent=await store.readPoint({topicId:incumbents[0],at:through});
   assert.ok(newcomer.heat<incumbent.heat,'the newcomer is already out of the top ten at confirmation');
   assert.deepEqual(admitted.at(-1),{id:'newcomer',at:T0+2000});
   assert.equal(admitted.length,11);
   assert.equal((await store.readOverviewAdmissions({at:T0+1000})).length,10);
  },{dir});
  await withStore(async store=>{
   const admitted=await store.readOverviewAdmissions({at:T0+10*MINUTE});
   assert.deepEqual(admitted.at(-1),{id:'newcomer',at:T0+2000});
   assert.equal(admitted.length,11);
  },{dir});
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('live, page-by-page and checkpoint-restored projections agree',async()=>{
 const times=[T0,T0+1500,T0+2000];
 const liveDir=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-live-'));
 const restoredDir=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-restored-'));
 const checkpoint=path.join(liveDir,'checkpoint.json');
 try{
  const livePoints=await (async()=>{
   const store=await openStore({stateDir:liveDir,inline:true});
   try{
    await store.beginSegment({sourceId:SOURCE,streamId:DEMO_STREAM,cursor:'c-000',confirmedThrough:SEGMENT_START});
    await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-000',events:DEMO_EVENTS});
    const points={};
    for(const revision of ['original','latest'])points[revision]=await Promise.all(times.map(at=>store.readPoint({topicId:'transit',at,revision})));
    const range=await store.readRange({topicId:'transit',from:T0,to:T0+2000,step:500,revision:'latest'});
    return {points,range};
   }finally{await store.close();}
  })();
  const restored=await (async()=>{
   const store=await openStore({stateDir:restoredDir,inline:true});
   try{
    await store.beginSegment({sourceId:SOURCE,streamId:DEMO_STREAM,cursor:'c-000',confirmedThrough:SEGMENT_START});
    await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-000',events:DEMO_PAGES[0].value.events});
    const exported=await store.exportCheckpoint({file:checkpoint});
    assert.ok(fs.existsSync(exported.file));
    assert.equal(exported.checksum.length,64);
    const dir2=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-import-'));
    const second=await openStore({stateDir:dir2,inline:true});
    try{
     await second.importCheckpoint({file:checkpoint});
     await second.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-011',events:DEMO_PAGES[1].value.events});
     const retry=await second.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-013',events:DEMO_PAGES[0].value.events});
     assert.equal(retry.duplicates,11);
     const points={};
     for(const revision of ['original','latest'])points[revision]=await Promise.all(times.map(at=>second.readPoint({topicId:'transit',at,revision})));
     const range=await second.readRange({topicId:'transit',from:T0,to:T0+2000,step:500,revision:'latest'});
     return {points,range};
    }finally{await second.close();fs.rmSync(dir2,{recursive:true,force:true});}
   }finally{await store.close();}
  })();
  for(const revision of ['original','latest']){
   for(let index=0;index<times.length;index++){
    assert.equal(restored.points[revision][index].heat,livePoints.points[revision][index].heat,revision+' @ '+times[index]);
    assert.deepEqual(restored.points[revision][index].viewpoint,livePoints.points[revision][index].viewpoint);
    assert.deepEqual(restored.points[revision][index].emotion,livePoints.points[revision][index].emotion);
   }
  }
  assert.deepEqual(restored.range.series,livePoints.range.series);
  assert.equal(livePoints.points.original[0].heat,360);
  assert.equal(livePoints.points.latest[0].heat,330);
 }finally{
  fs.rmSync(liveDir,{recursive:true,force:true});
  fs.rmSync(restoredDir,{recursive:true,force:true});
 }
});

test('replayed events are deduplicated and a stale cursor is reported',async()=>{
 await withStore(async store=>{
  await store.beginSegment({sourceId:SOURCE,streamId:DEMO_STREAM,cursor:'c-000',confirmedThrough:SEGMENT_START});
  await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-000',events:DEMO_EVENTS});
  const before=await store.readPoint({topicId:'transit',at:T0,revision:'latest'});
  const statusBefore=await store.status();
  const again=await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-013',events:DEMO_EVENTS});
  assert.equal(again.duplicates,DEMO_EVENTS.length);
  const after=await store.readPoint({topicId:'transit',at:T0,revision:'latest'});
  assert.equal(after.heat,before.heat);
  const statusAfter=await store.status();
  assert.equal(statusAfter.events,statusBefore.events);
  const stale=await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-999',events:[]});
  assert.equal(stale.stale,true);
  assert.equal(stale.cursor,'c-013');
 });
});

test('a confirmed gap keeps the old segment readable and the new segment restarts from zero',async()=>{
 await withStore(async store=>{
  await store.beginSegment({sourceId:SOURCE,streamId:DEMO_STREAM,cursor:'c-000',confirmedThrough:SEGMENT_START});
  await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-000',events:MINIMAL_CASE.events});
  await store.beginSegment({sourceId:SOURCE,streamId:'demo-run-2',cursor:'c-2-000',confirmedThrough:T0+10000,gap:{from:T0+1000,to:T0+10000,reason:'restart'}});
  const unknown=await store.readPoint({topicId:'transit',at:T0+5000,revision:'latest'});
  assert.equal(unknown.available,false);
  assert.equal(unknown.reason,'gap');
  const old=await store.readPoint({topicId:'transit',at:T0,revision:'latest'});
  assert.equal(old.available,true);
  assert.equal(old.heat,360);
  const fresh=await store.readPoint({topicId:'transit',at:T0+10000,revision:'latest'});
  assert.equal(fresh.available,true);
  assert.equal(fresh.heat,0,'the new segment starts from an independent zero state');
  await store.applyBatch({sourceId:SOURCE,streamId:'demo-run-2',expectedCursor:'c-2-000',events:[{
   contractVersion:1,sourceId:SOURCE,streamId:'demo-run-2',cursor:'c-2-001',eventId:'e-2-001',
   occurredAt:T0+10000,publishedAt:T0+10020,type:'record.published',
   data:{topicId:'transit',recordId:'p-new',layer:'post',parentId:null,viewpointId:'increase',emotionId:'e05'}
  }]});
  const restarted=await store.readPoint({topicId:'transit',at:T0+10000,revision:'latest'});
  assert.equal(restarted.heat,300,'a post contributes its base score only in the new segment');
  const coverage=await store.readCoverage();
  assert.equal(coverage.segments.length,2);
  assert.equal(coverage.gaps.length,1);
 });
});

test('checkpoint import verifies checksum, version and source',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-check-'));
 const file=path.join(dir,'checkpoint.json');
 try{
  const store=await openStore({stateDir:dir,inline:true});
  await openMinimal(store);
  const summary=await store.exportCheckpoint({file});
  await store.close();
  const good=JSON.parse(fs.readFileSync(file,'utf8'));
  const secondDir=path.join(dir,'b');
  const second=await openStore({stateDir:secondDir,inline:true});
  try{
   await second.beginSegment({sourceId:SOURCE,streamId:'demo-run-0',cursor:'c-0'});
   const tampered={...good,sourceId:'other'};
   await assert.rejects(()=>second.importCheckpoint({document:tampered}),/checksum/);
   const {checksum:ignored,...payload}=good;
   void ignored;
   const altered={...payload,projectorVersion:'projector-0'};
   altered.checksum=crypto.createHash('sha256').update(stableStringify(altered)).digest('hex');
   await assert.rejects(()=>second.importCheckpoint({document:altered}),/projector/);
   const wrongSource={...payload,sourceId:'other'};
   wrongSource.checksum=crypto.createHash('sha256').update(stableStringify(wrongSource)).digest('hex');
   await assert.rejects(()=>second.importCheckpoint({document:wrongSource}),/source/);
   await second.importCheckpoint({file});
   const original=await second.readPoint({topicId:MINIMAL_CASE.topicId,at:T0,revision:'original'});
   const latest=await second.readPoint({topicId:MINIMAL_CASE.topicId,at:T0,revision:'latest'});
   assert.equal(original.heat,360);
   assert.equal(latest.heat,330);
  }finally{await second.close();}
  assert.equal(summary.checksum.length,64);
 }finally{
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});

test('the storage worker serializes operations off the main thread',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-worker-'));
 const store=await openStore({stateDir:dir,inline:false,timeoutMs:20000});
 try{
  await openMinimal(store);
  await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-006',events:[MINIMAL_CASE.correction]});
  const point=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0+30*MINUTE,revision:'latest'});
  assert.equal(point.heat,165);
  const status=await store.status();
  assert.equal(status.sourceId,SOURCE);
  assert.equal(status.segments,1);
 }finally{
  await store.close();
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});

test('a budget below the database size degrades instead of advancing confirmation',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-budget-'));
 const store=await openStore({stateDir:dir,inline:true,budgetBytes:1});
 try{
  await store.beginSegment({sourceId:SOURCE,streamId:DEMO_STREAM,cursor:'c-000',confirmedThrough:SEGMENT_START});
  const result=await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-000',events:MINIMAL_CASE.events});
  assert.equal(result.degraded,true);
  assert.equal(result.confirmedThrough,SEGMENT_START,'the confirmation boundary stops advancing');
  const point=await store.readPoint({topicId:MINIMAL_CASE.topicId,at:T0,revision:'latest'});
  assert.equal(point.available,false);
  assert.equal(point.reason,'unconfirmed');
 }finally{
  await store.close();
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});

test('public state never stores record text',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-text-'));
 const file=path.join(dir,'checkpoint.json');
 const store=await openStore({stateDir:dir,inline:true});
 try{
  await store.beginSegment({sourceId:SOURCE,streamId:DEMO_STREAM,cursor:'c-000',confirmedThrough:SEGMENT_START});
  await store.applyBatch({sourceId:SOURCE,streamId:DEMO_STREAM,expectedCursor:'c-000',events:DEMO_EVENTS});
  await store.exportCheckpoint({file});
  const dump=fs.readFileSync(file,'utf8');
  for(const phrase of ['同感，晚上十点以后很难等到车。','可以先查实时到站再出门。','"text"']){
   assert.equal(dump.includes(phrase),false,'checkpoint leaked '+phrase);
  }
 }finally{
  await store.close();
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});

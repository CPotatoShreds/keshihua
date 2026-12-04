import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {buildV1Corpus} from '../corpus/v1/generate.js';
import {createDemoSource} from '../corpus/v1/serve.js';
import {openArchive} from '../corpus/v1/archive.js';
import {openStore} from '../server/v1/store-client.js';
import {createSourceClient} from '../server/v1/transport.js';
import {createIngest} from '../server/v1/ingest.js';
import {createContentService} from '../server/v1/content.js';
import {validateDiscussion} from '../shared/v1/contract.js';

const ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-ingest-'));
const ARCHIVE=path.join(ROOT,'archive');
const MANIFEST=buildV1Corpus({out:ARCHIVE,seed:'ingest',start:1795910400000,days:1,total:400,topicCount:2});
const TOKEN='demo';

test.after(()=>fs.rmSync(ROOT,{recursive:true,force:true,maxRetries:5,retryDelay:100}));

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function waitFor(ingest,predicate,{ms=15000,label='condition'}={}){
 const started=Date.now();
 while(Date.now()-started<ms){
  const status=ingest.status();
  if(predicate(status))return status;
  await sleep(50);
 }
 throw new Error('timed out waiting for '+label+': '+JSON.stringify(ingest.status()));
}

function walk(records,visit){
 for(const record of records??[]){
  visit(record);
  walk(record.comments,visit);
  walk(record.replies,visit);
 }
}

test('the coordinator backfills, goes live and resumes without double counting',async t=>{
 const source=createDemoSource({dir:ARCHIVE,port:0,token:TOKEN,startAt:MANIFEST.windowStart+6*3600000,speed:200});
 const port=await source.listen();
 t.after(()=>source.close());
 const stateDir=path.join(ROOT,'state-a');
 const store=await openStore({stateDir,inline:true});
 const content=createContentService({source:createSourceClient({baseUrl:'http://127.0.0.1:'+port,token:TOKEN})});
 const ingest=createIngest({source:createSourceClient({baseUrl:'http://127.0.0.1:'+port,token:TOKEN}),store,content,batchMs:40});
 try{
  ingest.start();
  const live=await waitFor(ingest,status=>status.mode==='live'&&status.cursor!==null,{label:'live'});
  assert.equal(live.sourceId,MANIFEST.sourceId);
  assert.equal(live.streamId,MANIFEST.streamId);
  assert.ok(live.events>0);
  assert.ok(live.confirmedThrough!==null);
  const topic=MANIFEST.topics[0].topicId;
  const point=await store.readPoint({topicId:topic,at:live.confirmedThrough,revision:'latest'});
  assert.equal(point.available,true);
  assert.ok(point.heat>0);
  const before={heat:point.heat,publications:point.publications,revision:point.revision};
  await ingest.stop();
  // Restart against the same state directory: the checkpoint cursor is reused.
  const store2=await openStore({stateDir,inline:true});
  const ingest2=createIngest({source:createSourceClient({baseUrl:'http://127.0.0.1:'+port,token:TOKEN}),store:store2,batchMs:40});
  try{
   ingest2.start();
   const resumed=await waitFor(ingest2,status=>status.mode==='live',{label:'resumed live'});
   assert.equal(resumed.streamId,MANIFEST.streamId);
   const after=await store2.readPoint({topicId:topic,at:live.confirmedThrough,revision:'latest'});
   assert.equal(after.available,true);
   assert.equal(after.heat,before.heat,'restart must not double count');
   assert.equal(after.publications,before.publications);
  }finally{
   await ingest2.stop();
   await store2.close();
  }
 }finally{
  await ingest.stop();
  await store.close();
 }
});

test('platform mode keeps durable history and leaves a gap for events missed while offline',async()=>{
 const store=await openStore({stateDir:path.join(ROOT,'state-platform'),inline:true});
 const start=MANIFEST.windowStart,topic=MANIFEST.topics[0],topicId=topic.topicId;
 let time=start,subscription=0,replayed=0,resumeFirst;
 const disconnected=new Promise(resolve=>{resumeFirst=resolve;});
 const starts=[];
 function event(sequence,type,at,data){
  return {contractVersion:1,sourceId:'platform',streamId:'live',cursor:'c-'+sequence,
   eventId:'e-'+sequence,occurredAt:at,publishedAt:at,type,data};
 }
 const post=(sequence,at)=>event(sequence,'record.published',at,{
  topicId,recordId:'p-'+sequence,layer:'post',parentId:null,viewpointId:topic.viewpoints[0].id,emotionId:null
 });
 const watermark=(sequence,at)=>event(sequence,'stream.watermark',at,{confirmedThrough:at});
 const source={
  async snapshot(){return {sourceId:'platform',streamId:'live',cursor:subscription===0?'c-001':'c-009',
   confirmedThrough:time-1000,topics:[topic]};},
  async replay(){replayed++;throw new Error('platform must not replay');},
  async events({after,onConnected,onEvent,signal}){
   starts.push(after);
   await onConnected();
   if(++subscription===1){
    await onEvent(post('002',start));
    await onEvent(watermark('003',start+1000));
    await disconnected;
    throw Object.assign(new Error('disconnected'),{code:'network_error'});
   }
   // It was published on the new connection, but belongs to a missed second.
   await onEvent(post('010',start+299500));
   await onEvent(event('011','metric.corrected',start+300100,{revision:1,changes:[{
    effectiveAt:start+2000,topicId,layer:'post',viewpointId:topic.viewpoints[0].id,emotionId:null,metric:'likes',delta:5
   }]}));
   await onEvent(post('012',start+300200));
   await onEvent(watermark('013',start+301000));
   if(!signal.aborted)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  }
 };
 const ingest=createIngest({source,store,replayHistory:false,now:()=>time,batchSize:1,backoff:[1]});
 try{
  ingest.start();
  await waitFor(ingest,status=>status.confirmedThrough===start+1000,{label:'local platform watermark'});
  const saved=await store.readPoint({topicId,at:start+1000});
  assert.ok(saved.available&&saved.heat>0);
  assert.equal((await store.readPoint({topicId,at:start-1000})).available,false);
  time=start+300000;
  resumeFirst();
  await waitFor(ingest,status=>status.confirmedThrough===start+301000,{label:'new platform segment'});
  assert.deepEqual(starts,['c-001','c-009']);
  assert.equal(replayed,0);
  assert.deepEqual((await store.readCoverage()).gaps,[{from:start+2000,to:start+300000,reason:'not_received'}]);
  assert.deepEqual((await store.readPoint({topicId,at:start+1000})).viewpoint,saved.viewpoint);
  assert.equal((await store.readPoint({topicId,at:start+200000})).available,false);
  const resumed=await store.readPoint({topicId,at:start+301000});
  assert.ok(resumed.available);
  assert.equal(resumed.publications,1);
  await ingest.stop();
  const offline=createIngest({source:{async snapshot(){throw new Error('offline');}},store,replayHistory:false,backoff:[1]});
  try{
   offline.start();
   const restored=await waitFor(offline,status=>status.mode==='offline',{label:'offline restart'});
   assert.equal(restored.confirmedThrough,start+301000);
   assert.equal(offline.snapshot().topics[0].topicId,topicId);
   assert.equal((await store.readPoint({topicId,at:start+1000})).heat,saved.heat);
  }finally{await offline.stop();}
 }finally{
  resumeFirst();
  await ingest.stop();
  await store.close();
 }
});

test('content requests stay locked until authorization is confirmed and strip text',async()=>{
 const source=createDemoSource({dir:ARCHIVE,port:0,token:TOKEN,initialRatio:.9,speed:200});
 const port=await source.listen();
 try{
  const client=createSourceClient({baseUrl:'http://127.0.0.1:'+port,token:TOKEN});
  const content=createContentService({source:client});
  await assert.rejects(()=>content.discussion(MANIFEST.topics[0].topicId,{from:MANIFEST.windowStart,to:MANIFEST.windowEnd,limit:5}),error=>error.code==='content_unconfirmed');
  content.setAuthorization(true);
  const topic=MANIFEST.topics[0].topicId;
  const discussion=await content.discussion(topic,{from:MANIFEST.windowStart,to:MANIFEST.windowEnd,sort:'time',limit:5});
  const check=validateDiscussion(discussion,{topicId:topic,from:MANIFEST.windowStart,to:MANIFEST.windowEnd,sort:'time',limit:5});
  assert.equal(check.ok,true,JSON.stringify(check.errors));
  walk(discussion.posts,record=>assert.equal(record.tokens,undefined,'text tokens must not leave the content service'));
  const words=await content.words(topic,{from:MANIFEST.windowStart,to:MANIFEST.windowEnd});
  assert.ok(words.words.length>0);
  assert.ok(words.sample.records>0);
  assert.ok(words.sample.records<=600);
  const encoded=JSON.stringify(words);
  assert.equal(encoded.includes('tokens'),false);
  for(const record of (await (async()=>{
   const archive=openArchive(ARCHIVE);
   try{return (archive.recordsFor(topic)??[]).slice(0,5);}finally{archive.close();}
  })()))assert.equal(encoded.includes(record.text),false,'word results must not contain record text');
  const root=words.words[0].word;
  const tree=await content.wordTree(topic,{from:MANIFEST.windowStart,to:MANIFEST.windowEnd,root});
  assert.equal(tree.root,root);
  const nodeKeys=node=>node?Object.keys(node).sort():[];
  const walkTree=(node,visit)=>{if(!node)return;visit(node);for(const child of node.children??[])walkTree(child,visit);};
  walkTree(tree.left,node=>assert.deepEqual(nodeKeys(node),['children','count','word']));
  walkTree(tree.right,node=>assert.deepEqual(nodeKeys(node),['children','count','word']));
  const firstWords=await content.words(topic,{from:MANIFEST.windowStart+1000,to:MANIFEST.windowEnd});
  const secondWords=await content.words(topic,{from:MANIFEST.windowStart+1000,to:MANIFEST.windowEnd});
  assert.equal(firstWords.cache,'miss');
  assert.equal(secondWords.cache,'hit');
  content.noteEvent({type:'record.visibility',data:{topicId:topic}});
  const afterRevocation=await content.words(topic,{from:MANIFEST.windowStart+1000,to:MANIFEST.windowEnd});
  assert.equal(afterRevocation.cache,'miss');
  assert.ok(afterRevocation.contentEpoch>firstWords.contentEpoch,'a retraction invalidates open content views');
  assert.ok(afterRevocation.contentVersion>firstWords.contentVersion,'a retraction bumps the topic content version');
 }finally{
  await source.close();
 }
});

test('a generation change opens a new segment and keeps the old one readable',async t=>{
 const source=createDemoSource({dir:ARCHIVE,port:0,token:TOKEN,initialRatio:.8,speed:200});
 const port=await source.listen();
 t.after(()=>source.close());
 const stateDir=path.join(ROOT,'state-seek');
 const store=await openStore({stateDir,inline:true});
 const ingest=createIngest({source:createSourceClient({baseUrl:'http://127.0.0.1:'+port,token:TOKEN}),store,batchMs:40});
 try{
  ingest.start();
  const first=await waitFor(ingest,status=>status.mode==='live',{label:'first live'});
  const coverageBefore=await store.readCoverage();
  assert.equal(coverageBefore.segments.length,1);
  const response=await fetch('http://127.0.0.1:'+port+'/control',{
   method:'POST',
   headers:{Authorization:'Bearer '+TOKEN,'Content-Type':'application/json'},
   body:JSON.stringify({seekIndex:50})
  });
  assert.equal(response.status,200);
  const seek=await response.json();
  assert.equal(seek.streamId,'demo-run-2');
  const second=await waitFor(ingest,status=>status.streamId==='demo-run-2'&&status.mode==='live',{label:'second generation live'});
  assert.notEqual(second.streamId,first.streamId);
  const coverageAfter=await store.readCoverage();
  assert.ok(coverageAfter.segments.length>=2);
  assert.ok(coverageAfter.gaps.length>=1);
 }finally{
  await ingest.stop();
  await store.close();
 }
});

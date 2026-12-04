import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {buildV1Corpus} from '../corpus/v1/generate.js';
import {createDemoSource} from '../corpus/v1/serve.js';
import {createV1App} from '../server/v1/app.js';
import {createPublicApi} from '../server/v1/public-api.js';
import {DEMO_SNAPSHOT} from '../shared/v1/fixtures.js';
import {createSseParser} from '../shared/v1/sse.js';

const ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-app-'));
const ARCHIVE=path.join(ROOT,'archive');
const MANIFEST=buildV1Corpus({out:ARCHIVE,seed:'app',start:1795910400000,days:1,total:400,topicCount:2});
const TOKEN='demo';

test.after(()=>fs.rmSync(ROOT,{recursive:true,force:true,maxRetries:5,retryDelay:100}));

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function waitFor(fn,{ms=20000,label='condition'}={}){
 const started=Date.now();
 while(Date.now()-started<ms){
  try{
   const value=await fn();
   if(value)return value;
  }catch{}
  await sleep(100);
 }
 throw new Error('timed out waiting for '+label);
}

async function getJson(base,route){
 const response=await fetch(base+route);
 const body=await response.json();
 return {status:response.status,body};
}

test('snapshot and live subscribers share a single current-frame calculation',async()=>{
 const confirmedThrough=DEMO_SNAPSHOT.confirmedThrough;
 const retentionStart=confirmedThrough-3600000;
 const state={mode:'live',streamId:DEMO_SNAPSHOT.streamId,confirmedThrough,revision:0,
  coverage:{segments:[{from:retentionStart,to:null}],gaps:[]}};
 let reads=0;
 const api=createPublicApi({
  ingest:{snapshot:()=>DEMO_SNAPSHOT,status:()=>state},
  store:{
   async readOverviewAdmissions(){return [{id:DEMO_SNAPSHOT.topics[0].topicId,at:retentionStart}];},
   async readPoint(){reads++;return {available:true,heat:100,viewpoint:{},viewpointRecent:{},emotion:{}};}
  },
  content:{status:()=>({contentEpoch:1})}
 });
 const [snapshot,first,second]=await Promise.all([api.snapshot(),api.liveUpdate(),api.liveUpdate()]);
 assert.equal(reads,DEMO_SNAPSHOT.topics.length);
 assert.equal(snapshot.retentionStart,retentionStart);
 assert.deepEqual(snapshot.frames,first.frames);
 assert.deepEqual(snapshot.heatState.admissions,[{id:DEMO_SNAPSHOT.topics[0].topicId,at:retentionStart}]);
 assert.deepEqual(first,second);
 assert.deepEqual((await api.snapshot()).heatState,snapshot.heatState);
 assert.equal(reads,DEMO_SNAPSHOT.topics.length);
});

async function readEvents(base,{ms=2500}={}){
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),ms);
 const parser=createSseParser();
 const frames=[];
 try{
  const response=await fetch(base+'/api/stream?since=0',{headers:{Accept:'text/event-stream'},signal:controller.signal});
  assert.equal(response.status,200);
  const reader=response.body.getReader();
  try{
   while(frames.length<4){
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

test('the v1 Node entry serves the same-origin API the existing UI reads',{timeout:60000},async t=>{
 const source=createDemoSource({dir:ARCHIVE,port:0,token:TOKEN,initialRatio:.9,speed:200});
 const sourcePort=await source.listen();
 t.after(()=>source.close());
 const stateDir=path.join(ROOT,'state');
 const app=await createV1App({
  kind:'demo',
  sourceUrl:'http://127.0.0.1:'+sourcePort,
  sourceToken:TOKEN,
  stateDir,
  host:'127.0.0.1',
  port:0,
  budgetBytes:256*1024*1024
 });
 t.after(()=>app.close());
 const port=await app.listen();
 const base='http://127.0.0.1:'+port;
 const health=await waitFor(async()=>{
  const result=await getJson(base,'/health');
  return result.body.mode==='live'?result.body:null;
 },{label:'live health'});
 assert.equal(health.mode,'live');
 const snapshot=await getJson(base,'/api/snapshot');
 assert.equal(snapshot.status,200);
 const body=snapshot.body;
 assert.equal(body.model,'platform-v1');
 assert.ok(body.topics.length>=2);
 assert.equal(body.topics[0].clusters.length,5);
 assert.equal(body.frames.length,1);
 assert.equal(body.frames[0].time,body.confirmedThrough);
 assert.equal(body.streamSeq,body.frames[0].seq);
 assert.ok(body.retentionStart<body.frames[0].time);
 assert.equal(body.frames[0].values[body.topics[0].id].counts.h1.length,5);
 assert.ok(body.confirmedThrough!==null);
 assert.ok(body.coverage.segments.length>=1);
 assert.equal(body.source.kind,'demo');
 assert.ok(body.heatState.values[body.topics[0].id].length===5);
 assert.ok(Object.hasOwn(body.heatState.emotions,body.topics[0].id));
 assert.ok(body.contentEpoch>=1);
 const revision=await getJson(base,'/api/heat/history?revision=999&at='+body.confirmedThrough);
 assert.equal(revision.status,404);
 assert.equal(revision.body.error,'revision_unavailable');
 const point=await getJson(base,'/api/heat/history?at='+body.confirmedThrough);
 assert.equal(point.status,200);
 assert.equal(point.body.available,true);
 assert.equal(point.body.values[body.topics[0].id].length,5);
 assert.deepEqual(point.body.emotions,body.heatState.emotions);
 assert.equal(point.body.heatScale,30);
 const range=await getJson(base,'/api/heat/history?from='+(body.confirmedThrough-3600000)+'&to='+body.confirmedThrough+'&points=60&topicId='+encodeURIComponent(body.topics[0].id));
 assert.equal(range.status,200);
 assert.ok(range.body.times.length>=2);
 assert.equal(range.body.series[body.topics[0].id].length,range.body.times.length);
 const preview=await getJson(base,'/api/heat/preview?from='+body.retentionStart+'&to='+body.confirmedThrough+'&points=100');
 assert.equal(preview.status,200);
 assert.equal(preview.body.historyRevision,body.historyRevision);
 assert.ok(preview.body.segments[0].times.at(-1)<=body.confirmedThrough);
 assert.ok(preview.body.segments[0].series[body.topics[0].id].some(value=>value>0));
 const topicId=body.topics[0].id;
 const samples=await getJson(base,'/api/heat/series?topicId='+encodeURIComponent(topicId)+'&points=40&revision=original');
 assert.equal(samples.status,200);
 assert.equal(samples.body.revision,'original');
 assert.ok(samples.body.segments.length);
 const section=samples.body.segments[0];
 assert.ok(section.times.length>1);
 assert.equal(section.emotions.length,section.times.length);
 const sampledAt=section.times.at(-1);
 const exact=await getJson(base,'/api/heat/history?topicId='+encodeURIComponent(topicId)+'&at='+sampledAt+'&revision=original');
 assert.deepEqual(section.emotions.at(-1),exact.body.emotions[topicId]);
 assert.deepEqual(section.heat.at(-1),exact.body.values[topicId]);
 assert.deepEqual(section.counts.at(-1),exact.body.counts[topicId]);
 const history=await getJson(base,'/api/topic/'+encodeURIComponent(topicId)+'/history');
 assert.equal(history.status,200);
 assert.ok(history.body.rows.length>0);
 assert.equal(history.body.rows[0].weighted.length,5);
 const from=MANIFEST.windowStart,to=MANIFEST.windowEnd;
 const discussion=await getJson(base,'/api/topic/'+encodeURIComponent(topicId)+'/discussion?from='+from+'&to='+to+'&limit=3&sort=time');
 assert.equal(discussion.status,200);
 assert.ok(Array.isArray(discussion.body.posts));
 for(const post of discussion.body.posts.slice(0,3)){
  assert.equal(typeof post.id,'string');
  assert.equal(post.layer,'post');
  assert.ok(Number.isInteger(post.cluster)&&post.cluster>=0&&post.cluster<5);
  assert.equal(typeof post.emotion,'string');
  assert.equal(typeof post.time,'number');
  assert.equal(typeof post.text,'string');
 }
 const words=await getJson(base,'/api/topic/'+encodeURIComponent(topicId)+'/words?from='+from+'&to='+to+'&limit=20');
 assert.equal(words.status,200);
 assert.ok(words.body.words.length>0);
 assert.deepEqual(words.body.records,[]);
 assert.equal(JSON.stringify(words.body).includes('tokens'),false);
 const root=words.body.words[0].word;
 const tree=await getJson(base,'/api/topic/'+encodeURIComponent(topicId)+'/word-tree?from='+from+'&to='+to+'&root='+encodeURIComponent(root));
 assert.equal(tree.status,200);
 assert.equal(tree.body.root,root);
 assert.ok(tree.body.count>0);
 const keys=node=>node?Object.keys(node).sort():[];
 const walkTree=(node,visit)=>{if(!node)return;visit(node);for(const child of node.children??[])walkTree(child,visit);};
 walkTree(tree.body.left,node=>assert.deepEqual(keys(node),['children','count','token']));
 const status=await getJson(base,'/api/corpus/status');
 assert.equal(status.status,200);
 assert.equal(status.body.mode,'live');
 assert.equal(status.body.connected,true);
 assert.ok(status.body.storage&&status.body.storage.bytes>0);
 const frames=await readEvents(base,{ms:4000});
 const eventNames=frames.map(frame=>frame.event);
 assert.ok(eventNames.includes('heat')||eventNames.includes('frames'),eventNames.join(','));
 const heatFrame=frames.find(frame=>frame.event==='heat');
 if(heatFrame)assert.ok(JSON.parse(heatFrame.data).values);
 const page=await fetch(base+'/');
 assert.equal(page.status,200);
 assert.match(await page.text(),/观潮|<div id="root"|<!doctype html>/i);
});

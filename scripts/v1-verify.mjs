#!/usr/bin/env node
// Structural verification for a v1 demo archive (full-scale evidence).
// Streams the event file and discussion shards; does not modify the archive.
//
// node scripts/v1-verify.mjs --dir corpus/out/v1-full [--sample 5000]

import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {openArchive} from '../corpus/v1/archive.js';
import {validateEvent} from '../shared/v1/contract.js';

const argv=process.argv.slice(2);
const value=(name,fallback)=>{
 const index=argv.indexOf('--'+name);
 return index>=0&&argv[index+1]&&!argv[index+1].startsWith('--')?argv[index+1]:fallback;
};
const dir=path.resolve(value('dir','corpus/out/v1-full'));
const sampleEvery=Math.max(1,Number(value('sample',5000)));
const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
const failures=[];
const fail=(code,detail)=>{if(failures.length<50)failures.push(code+(detail?': '+detail:''));};

const started=Date.now();
console.log('[verify] archive '+dir);
console.log('[verify] expected topics='+manifest.topics.length+' records='+manifest.stats.records+' events='+manifest.indexEntries);

const archive=openArchive(dir);
if(archive.count!==manifest.indexEntries)fail('index-count',archive.count+' != '+manifest.indexEntries);
const indexStat=fs.statSync(path.join(dir,manifest.indexFile));
if(indexStat.size!==manifest.indexEntries*archive.indexBytesPerEntry)fail('index-bytes',indexStat.size+' bytes');

const expectedCursor=index=>'c-1-'+String(index+1).padStart(8,'0');
const types=new Map();
const published={post:0,comment:0,reply:0};
let events=0,lastWatermark=null,lastCursorIndex=-1;
const eventFile=path.join(dir,manifest.eventFile);
const reader=createInterface({input:fs.createReadStream(eventFile,{encoding:'utf8'}),crlfDelay:Infinity});
for await(const line of reader){
 if(!line)continue;
 let event;
 try{event=JSON.parse(line);}catch{fail('event-json',events);continue;}
 events++;
 if(event.contractVersion!==1)fail('contract-version',events);
 if(event.cursor!==expectedCursor(events-1))fail('cursor',events+' -> '+event.cursor);
 if(event.eventId!=='e-1-'+String(events).padStart(8,'0'))fail('event-id',events);
 types.set(event.type,(types.get(event.type)??0)+1);
 if(event.type==='record.published'&&published[event.data?.layer]!==undefined)published[event.data.layer]++;
 if(event.type==='stream.watermark'){
  if(!Number.isSafeInteger(event.data?.confirmedThrough))fail('watermark-field',events);
  else if(lastWatermark!==null&&event.data.confirmedThrough<lastWatermark)fail('watermark-regressed',events);
  else lastWatermark=event.data.confirmedThrough;
 }
 if(events%sampleEvery===0){
  const check=validateEvent(event,{});
  if(!check.ok)fail('event-contract',events+' '+check.errors[0].code);
 }
 if(events%500000===0){
  const point=Math.min(archive.count-1,events-1);
  const indexed=archive.readEvent(point);
  if(indexed?.cursor!==event.cursor)fail('index-offset',events);
  console.log('[verify] events '+events+' / '+manifest.indexEntries+'  ('+Math.round((Date.now()-started)/1000)+'s)');
 }
}
if(events!==manifest.indexEntries)fail('event-count',events+' != '+manifest.indexEntries);
if(published.post!==manifest.stats.posts)fail('posts',published.post+' != '+manifest.stats.posts);
if(published.comment!==manifest.stats.comments)fail('comments',published.comment+' != '+manifest.stats.comments);
if(published.reply!==manifest.stats.replies)fail('replies',published.reply+' != '+manifest.stats.replies);
if(types.get('record.visibility')!==manifest.revokedRecordIds.length)fail('visibility-count',String(types.get('record.visibility')));
if(types.get('metric.corrected')!==manifest.corrections.length)fail('correction-count',String(types.get('metric.corrected')));
if(manifest.directoryUpdates.length!==(types.get('topic.upsert')??0))fail('directory-updates');
if(manifest.watermarks.length!==(types.get('stream.watermark')??0))fail('watermark-index');

let discussionRecords=0,topicsChecked=0;
for(const topic of manifest.topics){
 const file=path.join(dir,'discussion',topic.topicId+'.ndjson');
 if(!fs.existsSync(file)){fail('discussion-missing',topic.topicId);continue;}
 const records=[];
 const lines=createInterface({input:fs.createReadStream(file,{encoding:'utf8'}),crlfDelay:Infinity});
 for await(const line of lines){
  if(!line)continue;
  let record;try{record=JSON.parse(line);}catch{fail('record-json',topic.topicId);continue;}
  records.push(record);
 }
 discussionRecords+=records.length;
 const byId=new Map(records.map(record=>[record.recordId,record]));
 for(const record of records){
  if(record.topicId!==topic.topicId)fail('record-topic',record.recordId);
  if(record.layer==='post'){
   if(record.parentId!==null||record.rootId!==record.recordId)fail('post-structure',record.recordId);
  }else{
   if(!byId.has(record.parentId))fail('parent-missing',record.recordId);
   if(!byId.has(record.rootId))fail('root-missing',record.recordId);
  }
  if(record.revoked&&!manifest.revokedRecordIds.includes(record.recordId))fail('revoked-flag',record.recordId);
 }
 topicsChecked++;
 if(topicsChecked%20===0)console.log('[verify] discussion topics '+topicsChecked+' / '+manifest.topics.length);
}
if(discussionRecords!==manifest.stats.records)fail('discussion-count',discussionRecords+' != '+manifest.stats.records);
archive.close();

const summary={
 ok:failures.length===0,
 topics:manifest.topics.length,
 records:manifest.stats.records,
 posts:manifest.stats.posts,
 comments:manifest.stats.comments,
 replies:manifest.stats.replies,
 events,
 eventBytes:manifest.eventBytes,
 indexEntries:manifest.indexEntries,
 indexBytes:indexStat.size,
 discussionRecords,
 watermarks:types.get('stream.watermark')??0,
 corrections:types.get('metric.corrected')??0,
 visibility:types.get('record.visibility')??0,
 elapsedMs:Date.now()-started,
 failures
};
console.log(JSON.stringify(summary,null,2));
process.exitCode=failures.length?1:0;

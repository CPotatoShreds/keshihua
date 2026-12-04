// Deterministic demo platform archive for v1.
//
// Full-scale builds (7 days / 7,000,000 records) are streamed: each topic is
// generated and its events are written to a temporary sorted shard, then all
// topic shards plus the global watermark/correction shard are merged into one
// event file. Memory stays around one topic; the final archive keeps a compact
// binary event index (offset, length, time) instead of one JSON object per
// event.

import fs from 'node:fs';
import path from 'node:path';
import {hashString,mulberry32} from '../schema.js';
import {NEUTRAL_ID} from '../../shared/dutir.js';
import {tokenizeChinese} from '../../shared/chinese-segmentation.js';
import {cases} from './cases.js';
import {cities,stories} from './stories.js';
import {SUBJECT,STANCE,EMOTION,CONNECTIVE,AGREE,SKELETONS,TAILS} from './phrases/generic.js';
import {FLAVOR} from './phrases/archetypes.js';

export const V1_CORPUS_VERSION='v1-demo-6';
const INTERACTION_MULTIPLIER=12;
const DAY=86400000,MINUTE=60000,HOUR=3600000;
export const WATERMARK_STEP=30_000;
const INDEX_ENTRY=20;
const SOURCE='demo-stories-lifecycle-30s';
const STREAM='demo-run-1';

const EMOTIONS=['e0','e2','e4','e7','e9','e12','e15','e18','e20'];

const pick=(rng,list)=>list[Math.floor(rng()*list.length)];
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const pad=(value,width)=>String(value).padStart(width,'0');
const keyOf=(time,rank,kind,topicIndex,seq)=>pad(time,16)+'|'+rank+'|'+kind+'|'+pad(topicIndex,4)+'|'+pad(seq,8);

function allocate(total,count){
 const base=Math.floor(total/count),extra=total-base*count;
 return Array.from({length:count},(_,index)=>base+(index<extra?1:0));
}

function makeTopics(count,start,end,rng){
 const topics=[];
 const combinations=cities.flatMap(city=>stories.map((story,index)=>({city,story,index})));
 if(count>combinations.length)throw new RangeError('topicCount exceeds the number of distinct synthetic stories');
 for(let index=combinations.length-1;index>0;index--){
  const swap=Math.floor(rng()*(index+1));
  [combinations[index],combinations[swap]]=[combinations[swap],combinations[index]];
 }
 const latestStart=Math.max(start,end-12*HOUR);
 const stride=(latestStart-start)/Math.max(1,count-1);
 for(let index=0;index<count;index++){
  const entry=combinations[index];
  const featured=count>=8?cases.find((_,position)=>index===Math.floor(count*(.22+position*.24))):null;
  const story=featured??entry.story;
  const city=featured?'':entry.city;
  const storyIndex=featured?-1:entry.index;
  const bornAt=start+Math.floor(index*stride);
  const naturalDuration=(8+Math.floor(rng()*15))*HOUR;
  const endsAt=Math.min(end,bornAt+(featured?10*HOUR:naturalDuration));
  const phases=featured?.phases.map(([offset,title,kind,body,opinionWeights,emotions],position)=>({
   id:'phase-'+(position+1),time:bornAt+offset*MINUTE,title,kind,body,opinionWeights,emotions
  }));
  const closed=endsAt<end;
  topics.push({
   topicId:'topic-'+pad(index+1,3),
   title:city+story.headline,
   description:featured?'虚构演示案例':story.description,
   city,storyIndex,
   status:closed?'closed':'active',
   bornAt,
   endsAt,
   ...(closed?{closedAt:endsAt}:{}),
   revision:1,
   viewpoints:story.viewpoints.map(({label},position)=>({id:'vp-'+position,label})),
   vocabulary:story.viewpoints.map(({words})=>words),
   emotionTaxonomy:{id:'dutir',version:'1'},
   tags:[city,...story.tags].filter(Boolean),
   ...(phases?{phases,reactions:featured.reactions,milestones:phases.map(({id,time,title,kind,body})=>({id,time,title,kind,body}))}:{})
  });
 }
 return topics;
}

function weightedViewpoint(rng,topic,phase){
 let remaining=rng()*phase.opinionWeights.reduce((sum,value)=>sum+value,0);
 return topic.viewpoints.find((_,index)=>(remaining-=phase.opinionWeights[index])<0);
}

function classification(rng,topic,time,labeledChance){
 const phase=topic.phases?.findLast(item=>item.time<=time);
 return {
  phase,
  viewpoint:rng()<labeledChance?(phase?weightedViewpoint(rng,topic,phase):pick(rng,topic.viewpoints)):null,
  emotion:rng()<.9?pick(rng,phase?.emotions??EMOTIONS):null
 };
}

function textFor(rng,layer,topic,viewpoint,emotion,phase){
 const cluster=viewpoint?topic.viewpoints.indexOf(viewpoint):4;
 const keywords=topic.vocabulary[cluster]??['观望','后续','信息'];
 if(phase){
  const options=topic.reactions[cluster]??['等一下后续通报，先把目前公开的材料留一份。','这条先收藏，等能查到原始公告再下结论。'];
  const response=pick(rng,options);
  const opening=layer==='post'||rng()<.3?'看到「'+phase.title+'」。':'';
  const text=opening+response;
  return {text,tokens:tokenizeChinese(text),keywords};
 }
 const [first,second=first,third=second]=keywords;
 const slots={$topic:topic.title,$city:topic.city,$w1:first,$w2:second,$w3:third};
 const flavor=FLAVOR[topic.storyIndex]?.[cluster];
 const parts={
  subject:flavor&&rng()<.25?flavor:pick(rng,SUBJECT[cluster]),
  stance:pick(rng,STANCE[cluster]),
  emotion:pick(rng,EMOTION[emotion]??EMOTION[NEUTRAL_ID]),
  connective:pick(rng,CONNECTIVE),
  agree:pick(rng,AGREE)
 };
 const sequence=pick(rng,SKELETONS[layer]).map(part=>parts[part]??part);
 if(layer!=='reply'&&rng()<.18)sequence.push('。',pick(rng,TAILS[layer]));
 const tokens=sequence.flatMap(part=>part.split('|').map(token=>slots[token]??token)).filter(Boolean);
 if(!/[。！？]$/.test(tokens.at(-1)??''))tokens.push('。');
 return {text:tokens.join(''),tokens,keywords};
}

function makeRecords(topic,topicIndex,count,start,end,rng){
 const spanEnd=Math.min(end,topic.endsAt);
 const postEnd=Math.max(topic.bornAt,spanEnd-HOUR);
 const discussionEnd=Math.max(topic.bornAt,spanEnd-30*MINUTE);
 const responseTime=(parent,maxDelay)=>{
  const delay=Math.max(0,Math.min(maxDelay,discussionEnd-parent.occurredAt));
  return parent.occurredAt+Math.floor(delay*(1-Math.sqrt(1-rng())));
 };
 const posts=[],comments=[],records=[];
 const postCount=Math.max(topic.phases?.length??0,clamp(Math.round(count*.008),2,Math.max(2,Math.round(count*.05))));
 const commentCount=Math.min(count-postCount,Math.max(2,Math.round(count*.79)));
 const replyCount=Math.max(0,count-postCount-commentCount);
 for(let index=0;index<postCount;index++){
  const u=rng(),peak=.2;
  const position=u<peak?Math.sqrt(u*peak):1-Math.sqrt((1-u)*(1-peak));
  const source=topic.phases?.[index];
  const occurredAt=source?.time??(topic.bornAt+Math.floor(position*(postEnd-topic.bornAt)));
  const {viewpoint,emotion,phase}=classification(rng,topic,occurredAt,.90);
  const {text,tokens,keywords}=source?{
   text:source.body,tokens:tokenizeChinese(source.body),keywords:[source.title]
  }:textFor(rng,'post',topic,viewpoint,emotion,phase);
  const record={
   recordId:'p-'+topicIndex+'-'+index,parentId:null,rootId:null,layer:'post',topicId:topic.topicId,
   occurredAt,viewpointId:source?null:viewpoint?.id??null,emotionId:source?null:emotion,text,tokens,keywords,contentRevision:1,
   metrics:{views:(source?4400+index*700:200)+Math.floor(rng()*4800),likes:0,reposts:0,comments:0}
  };
  record.rootId=record.recordId;
  record.metrics.likes=Math.floor(rng()*Math.max(1,record.metrics.views/25));
  record.metrics.reposts=Math.floor(rng()*Math.max(1,record.metrics.likes/4));
  posts.push(record);
 }
 for(let index=0;index<commentCount;index++){
  const parent=pick(rng,posts);
  const occurredAt=responseTime(parent,3*HOUR);
  const {viewpoint,emotion,phase}=classification(rng,topic,occurredAt,.85);
  const {text,tokens,keywords}=textFor(rng,'comment',topic,viewpoint,emotion,phase);
  const record={
   recordId:'c-'+topicIndex+'-'+index,parentId:parent.recordId,rootId:parent.recordId,layer:'comment',topicId:topic.topicId,
   occurredAt,viewpointId:viewpoint?.id??null,emotionId:emotion,text,tokens,keywords,contentRevision:1,
   metrics:{likes:Math.floor(rng()*18),replies:0}
  };
  parent.metrics.comments++;
  comments.push(record);
 }
 for(let index=0;index<replyCount;index++){
  const parent=pick(rng,comments);
  const occurredAt=responseTime(parent,90*MINUTE);
  const {viewpoint,emotion,phase}=classification(rng,topic,occurredAt,.80);
  const {text,tokens,keywords}=textFor(rng,'reply',topic,viewpoint,emotion,phase);
  const record={
   recordId:'r-'+topicIndex+'-'+index,parentId:parent.recordId,rootId:parent.rootId,layer:'reply',topicId:topic.topicId,
   occurredAt,viewpointId:viewpoint?.id??null,emotionId:emotion,text,tokens,keywords,contentRevision:1,
   metrics:{likes:Math.floor(rng()*12)}
  };
  parent.metrics.replies++;
  records.push(record);
 }
 records.unshift(...posts,...comments);
 records.sort((a,b)=>a.occurredAt-b.occurredAt||a.recordId.localeCompare(b.recordId));
 return {records,posts,comments,postCount,commentCount,replyCount,spanEnd};
}

function topicEvents(topic,topicIndex,records,start,end,rng){
 const lines=[];
 let seq=0;
 const push=(time,type,data,rank=0,kind=0)=>{
  const event={contractVersion:1,sourceId:SOURCE,streamId:STREAM,cursor:'__CURSOR__',eventId:'__EVENTID__',occurredAt:time,publishedAt:time+120,type,data};
  lines.push(keyOf(time,rank,kind,topicIndex,seq++)+'\t'+JSON.stringify(event));
 };
 for(const record of records){
  push(record.occurredAt,'record.published',{
   topicId:record.topicId,recordId:record.recordId,layer:record.layer,parentId:record.parentId,
   viewpointId:record.viewpointId,emotionId:record.emotionId
  });
 }
 const interaction=(record,metric,delta,time)=>{
  if(delta<=0)return;
  push(time,'interaction.delta',{
   topicId:record.topicId,recordId:record.recordId,layer:record.layer,
   viewpointId:record.viewpointId,emotionId:record.emotionId,metric,delta:delta*INTERACTION_MULTIPLIER
  });
 };
 for(const record of records){
  const horizon=Math.min(topic.endsAt,record.occurredAt+30*MINUTE);
  const at=()=>record.occurredAt+Math.floor(rng()*Math.max(1,horizon-record.occurredAt));
  if(record.layer==='post'){
   const views=record.metrics.views;
   interaction(record,'views',Math.max(1,Math.floor(views*.6)),at());
   interaction(record,'views',Math.max(1,views-Math.floor(views*.6)),at());
   if(record.metrics.likes>0){
    const first=Math.ceil(record.metrics.likes*.5);
    interaction(record,'likes',first,at());
    interaction(record,'likes',record.metrics.likes-first,at());
   }
   if(record.metrics.reposts>0)interaction(record,'reposts',record.metrics.reposts,at());
  }else if(record.metrics.likes>0){
   const first=Math.floor(record.metrics.likes*.5)||1;
   interaction(record,'likes',first,at());
   if(record.metrics.likes>first)interaction(record,'likes',record.metrics.likes-first,at());
  }
 }
 lines.sort();
 return lines;
}

function globalEvents(topics,topicCount,start,end,corrections,revokedId){
 const lines=[];
 const topicIndex=topicCount;
 let seq=0;
 const push=(time,type,data,rank=1,kind=0)=>{
  const event={contractVersion:1,sourceId:SOURCE,streamId:STREAM,cursor:'__CURSOR__',eventId:'__EVENTID__',occurredAt:time,publishedAt:time+120,type,data};
  lines.push(keyOf(time,rank,kind,topicIndex,seq++)+'\t'+JSON.stringify(event));
 };
 for(let time=start+WATERMARK_STEP;time<=end;time+=WATERMARK_STEP)push(time,'stream.watermark',{confirmedThrough:time},2,4);
 const updated=topics[0];
 push(start+Math.floor((end-start)*.55),'topic.upsert',{
  topicId:updated.topicId,title:updated.title,description:updated.description,status:updated.status,bornAt:updated.bornAt,
  revision:2,viewpoints:[...updated.viewpoints,{id:'vp-new',label:'公开数据'}],emotionTaxonomy:updated.emotionTaxonomy,
  tags:[...updated.tags,'更新'],...(updated.closedAt?{closedAt:updated.closedAt}:{})
 },1,3);
 corrections.forEach((record,index)=>{
  const revision=index+1;
  push(start+Math.floor((end-start)*.7)+revision*MINUTE,'metric.corrected',{
   revision,changes:[{
    effectiveAt:record.occurredAt,topicId:record.topicId,layer:'post',
    viewpointId:record.viewpointId,emotionId:record.emotionId,metric:'likes',delta:-1
   }]
  },1,1);
 });
 if(revokedId){
  push(start+Math.floor((end-start)*.8),'record.visibility',{
   topicId:topics[0].topicId,recordId:revokedId,contentRevision:2,visibility:'hidden'
  },1,2);
 }
 lines.sort();
 return lines;
}

function openLineReader(file){
 const fd=fs.openSync(file,'r');
 const buffer=Buffer.alloc(1<<16);
 let start=0,end=0,eof=false,pieces=[];
 function fill(){
  if(start<end)return true;
  if(eof)return false;
  end=fs.readSync(fd,buffer,0,buffer.length,null);
  start=0;
  if(end===0){eof=true;return false;}
  return true;
 }
 return {
  next(){
   for(;;){
    const index=buffer.indexOf(10,start);
    if(index>=0&&index<end){
     const piece=buffer.subarray(start,index);
     start=index+1;
     const line=pieces.length?Buffer.concat([...pieces,piece]):piece;
     pieces=[];
     return line.toString('utf8');
    }
    if(start<end)pieces.push(Buffer.from(buffer.subarray(start,end)));
    start=0;
    end=0;
    if(!fill()){
     if(!pieces.length)return null;
     const line=Buffer.concat(pieces);
     pieces=[];
     return line.toString('utf8');
    }
   }
  },
  close(){try{fs.closeSync(fd);}catch{}}
 };
}

function splitLine(line){
 const tab=line.indexOf('\t');
 const key=line.slice(0,tab);
 const json=line.slice(tab+1);
 const [time,rank,kind,topicIndex,seq]=key.split('|');
 return {key,json,time:Number(time),rank:Number(rank),kind:Number(kind),topicIndex:Number(topicIndex),seq:Number(seq)};
}

export function buildV1Corpus({out,seed='v1',start=Date.now(),days=1,total=20000,topicCount=4,onProgress}={}){
 if(!Number.isSafeInteger(topicCount)||topicCount<1)throw new Error('topicCount must be a positive integer');
 if(total<topicCount*8)throw new Error('total must be at least topicCount * 8');
 const windowStart=Math.floor(start/1000)*1000;
 const windowEnd=windowStart+Math.max(1,days)*DAY;
 const rng=mulberry32(hashString(seed));
 const topics=makeTopics(topicCount,windowStart,windowEnd,rng);
 const counts=allocate(total,topicCount);
 fs.mkdirSync(out,{recursive:true});
 fs.mkdirSync(path.join(out,'events'),{recursive:true});
 fs.mkdirSync(path.join(out,'discussion'),{recursive:true});
 const temp=path.join(out,'.tmp');
 fs.rmSync(temp,{recursive:true,force:true});
 fs.mkdirSync(temp,{recursive:true});

 let corrections=[],revokedId=null;
 const stats={records:0,posts:0,comments:0,replies:0,events:0};
 const topicShards=[];
 for(let index=0;index<topics.length;index++){
  const topic=topics[index];
  const topicRng=mulberry32(hashString([seed,'topic',index].join('|')));
  const generated=makeRecords(topic,index,counts[index],windowStart,windowEnd,topicRng);
  if(index===0){
   const revoked=generated.comments[0];
   if(revoked){revoked.revoked=true;revokedId=revoked.recordId;}
   corrections=generated.posts.filter(record=>record.metrics.likes>2).slice(0,3);
  }
  const lines=topicEvents(topic,index,generated.records,windowStart,windowEnd,topicRng);
  for(const record of generated.records)for(const metric of ['views','likes','reposts']){
   if(record.metrics[metric]!==undefined)record.metrics[metric]*=INTERACTION_MULTIPLIER;
  }
  fs.writeFileSync(path.join(out,'discussion',topic.topicId+'.ndjson'),generated.records.map(record=>JSON.stringify(record)).join('\n')+'\n');
  const shard=path.join(temp,'topic-'+pad(index,4)+'.ndjson');
  fs.writeFileSync(shard,lines.join('\n')+'\n');
  topicShards.push(shard);
  stats.records+=generated.records.length;
  stats.posts+=generated.postCount;
  stats.comments+=generated.commentCount;
  stats.replies+=generated.replyCount;
  stats.events+=lines.length;
  onProgress?.({phase:'topics',done:index+1,total:topics.length});
 }

 const globalShard=path.join(temp,'global.ndjson');
 const globals=globalEvents(topics,topicCount,windowStart,windowEnd,corrections,revokedId);
 fs.writeFileSync(globalShard,globals.join('\n')+'\n');
 stats.events+=globals.length;

 // Merge the sorted shards. The shard line is `<key>\t<event-json>`; the key is
 // fixed-width so lexicographic order is event time order.
 const readers=topicShards.map(file=>openLineReader(file));
 readers.push(openLineReader(globalShard));
 const heap=[];
 const pushEntry=entry=>{
  heap.push(entry);
  let index=heap.length-1;
  while(index>0){
   const parent=(index-1)>>1;
   if(heap[parent].key<=heap[index].key)break;
   [heap[parent],heap[index]]=[heap[index],heap[parent]];
   index=parent;
  }
 };
 const popEntry=()=>{
  const top=heap[0],last=heap.pop();
  if(heap.length&&last){
   heap[0]=last;
   let index=0;
   for(;;){
    const left=index*2+1,right=left+1;
    let smallest=index;
    if(left<heap.length&&heap[left].key<heap[smallest].key)smallest=left;
    if(right<heap.length&&heap[right].key<heap[smallest].key)smallest=right;
    if(smallest===index)break;
    [heap[index],heap[smallest]]=[heap[smallest],heap[index]];
    index=smallest;
   }
  }
  return top;
 };
 readers.forEach((reader,readerIndex)=>{
  const line=reader.next();
  if(line){const entry=splitLine(line);entry.reader=reader;entry.readerIndex=readerIndex;entry.line=line;pushEntry(entry);}
 });

 const eventFile=path.join(out,'events','part-000.ndjson');
 const indexFile=path.join(out,'events','index.bin');
 const eventFd=fs.openSync(eventFile,'w');
 const indexFd=fs.openSync(indexFile,'w');
 let outBuffer='',outBytes=0;
 const indexChunk=Buffer.alloc(INDEX_ENTRY*200000);
 let indexUsed=0,indexCount=0;
 const watermarks=[],directoryUpdates=[];
 let lastWatermarkTime=null,lastWatermarkIndex=null;
 const flushIndex=()=>{
  if(indexUsed){fs.writeSync(indexFd,indexChunk,0,indexUsed*INDEX_ENTRY);indexUsed=0;}
 };
 const addIndex=(offset,length,time)=>{
  indexChunk.writeDoubleLE(offset,indexUsed*INDEX_ENTRY);
  indexChunk.writeUInt32LE(length,indexUsed*INDEX_ENTRY+8);
  indexChunk.writeDoubleLE(time,indexUsed*INDEX_ENTRY+12);
  indexUsed++;
  indexCount++;
  if(indexUsed===200000)flushIndex();
 };
 let merged=0;
 while(heap.length){
  const entry=popEntry();
  const cursor='c-1-'+pad(indexCount+1,8);
  const eventId='e-1-'+pad(indexCount+1,8);
  const json=entry.json.replace('"__CURSOR__"','"'+cursor+'"').replace('"__EVENTID__"','"'+eventId+'"');
  const length=Buffer.byteLength(json);
  addIndex(outBytes,length,entry.time);
  outBuffer+=json+'\n';
  outBytes+=length+1;
  if(outBuffer.length>1<<20){fs.writeSync(eventFd,outBuffer);outBuffer='';}
  if(entry.kind===4){watermarks.push(indexCount-1);lastWatermarkTime=entry.time;lastWatermarkIndex=indexCount-1;}
  if(entry.kind===3)directoryUpdates.push(indexCount-1);
  merged++;
  if(onProgress&&merged%1000000===0)onProgress({phase:'merge',done:merged});
  const next=entry.reader.next();
  if(next){const nextEntry=splitLine(next);nextEntry.reader=entry.reader;nextEntry.readerIndex=entry.readerIndex;nextEntry.line=next;pushEntry(nextEntry);}
 }
 if(outBuffer)fs.writeSync(eventFd,outBuffer);
 flushIndex();
 fs.closeSync(eventFd);
 fs.closeSync(indexFd);
 readers.forEach(reader=>reader.close());
 fs.rmSync(temp,{recursive:true,force:true});

 stats.events=indexCount;
 const publicTopics=topics.map(({city,storyIndex,vocabulary,phases,reactions,endsAt,...topic})=>topic);
 const manifest={
  version:V1_CORPUS_VERSION,
  sourceId:SOURCE,
  streamId:STREAM,
  seed,
  builtAt:Date.now(),
  windowStart,
  windowEnd,
  days,
  capabilities:{metrics:['views','likes','reposts'],discussion:true},
  topics:publicTopics,
  eventFile:'events/part-000.ndjson',
  indexFile:'events/index.bin',
  indexBytesPerEntry:INDEX_ENTRY,
  indexEntries:indexCount,
  eventBytes:outBytes,
  watermarks,
  directoryUpdates,
  stats,
  watermark:lastWatermarkTime===null?null:{cursor:'c-1-'+pad((lastWatermarkIndex??0)+1,8),confirmedThrough:lastWatermarkTime},
  revokedRecordIds:revokedId?[revokedId]:[],
  corrections:corrections.map((record,index)=>index+1),
  requested:{seed,start:windowStart,days,total,topicCount}
 };
 fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest));
 return manifest;
}

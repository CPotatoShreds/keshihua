// Authorized content service for v1 (V1-03): discussion proxying plus the word
// cloud and word tree over a bounded, time-sliced sample. Responses only carry
// computed words and sample metadata; text and tokens never leave this module.
// Every cache key includes source epoch, topic and content version, and results
// are re-checked against the current versions before they are cached or
// returned, so a revoked topic cannot be read back.

import {validateDiscussion,validateDiscussionQuery} from '../../shared/v1/contract.js';
import {normalizeWord} from '../../shared/corpus.js';
import {rankKeywords} from './keywords.js';
import {analysisTokens} from '../../shared/chinese-segmentation.js';
import {buildWordTree} from '../../shared/word-tree.js';
import {emotionMatches} from '../../shared/dutir.js';

const DEFAULT_TTL=20000;
const DEFAULT_CACHE_BYTES=16*1024*1024;
const SAMPLE_SLICES=6;
const SAMPLE_RECORDS=600;
const SAMPLE_TEXT_BYTES=2*1024*1024;

export class ContentError extends Error{
 constructor(code,status=503,detail=null){
  super(code);
  this.name='ContentError';
  this.code=code;
  this.status=status;
  this.detail=detail;
 }
}

const discussionParams=params=>({
 from:Number(params.from),
 to:Number(params.to),
 viewpointId:params.viewpointId??undefined,
 emotionId:params.emotionId??undefined,
 sort:params.sort??'time',
 cursor:params.cursor??undefined,
 limit:params.limit===undefined?20:Number(params.limit)
});

function stripTokens(records){
 return records.map(record=>{
  const {tokens,comments,replies,...rest}=record;
  void tokens;
  return {
   ...rest,
   ...(comments?{comments:stripTokens(comments)}:{}),
   ...(replies?{replies:stripTokens(replies)}:{}),
   ...(comments===undefined&&replies===undefined?{}:{})
  };
 });
}

function* walk(records){
 for(const record of records??[]){
  yield record;
  yield* walk(record.comments);
  yield* walk(record.replies);
 }
}

function cleanTree(node){
 if(!node)return null;
 return {
  word:node.token,
  count:node.count??0,
  children:(node.children??[]).map(cleanTree)
 };
}

export function createContentService({
 source,
 ttlMs=DEFAULT_TTL,
 maxCacheBytes=DEFAULT_CACHE_BYTES,
 maxConcurrency=4,
 sampleSlices=SAMPLE_SLICES,
 sampleRecords=SAMPLE_RECORDS,
 sampleTextBytes=SAMPLE_TEXT_BYTES,
 keywordBackground,
 log=()=>{}
}={}){
 let epoch=1;
 let authorized=false;
 const versions=new Map();
 const cache=new Map();
 const topicKeys=new Map();
 let cacheBytes=0;
 const inflight=new Map();
 let active=0;
 const waiting=[];

 const topicVersion=topicId=>versions.get(topicId)??0;
 const now=()=>Date.now();

 function dropKey(key){
  const entry=cache.get(key);
  if(!entry)return;
  cache.delete(key);
  cacheBytes-=entry.bytes;
  const topic=entry.topic;
  const keys=topicKeys.get(topic);
  if(keys){keys.delete(key);if(!keys.size)topicKeys.delete(topic);}
 }

 function clear(){
  cache.clear();
  topicKeys.clear();
  cacheBytes=0;
  inflight.clear();
 }

 function setAuthorization(ok){
  if(ok===authorized)return;
  authorized=ok;
  epoch++;
  clear();
 }

 function resetSource(){
  epoch++;
  versions.clear();
  clear();
 }

 function bump(topicId){
  if(!topicId)return;
  versions.set(topicId,topicVersion(topicId)+1);
  epoch++;
  clear();
 }

 function noteEvent(event){
  if(event?.type==='record.visibility')bump(event.data?.topicId);
 }

 function noteBatch(events){
  for(const event of events??[])noteEvent(event);
 }

 function cacheGet(key){
  const entry=cache.get(key);
  if(!entry)return null;
  if(entry.expires<=now()){
   dropKey(key);
   return null;
  }
  cache.delete(key);
  cache.set(key,entry);
  return entry.value;
 }

 function cacheSet(key,topic,value){
  const bytes=Buffer.byteLength(JSON.stringify(value));
  if(bytes>maxCacheBytes)return;
  dropKey(key);
  cache.set(key,{value,bytes,expires:now()+ttlMs,topic});
  cacheBytes+=bytes;
  if(!topicKeys.has(topic))topicKeys.set(topic,new Set());
  topicKeys.get(topic).add(key);
  for(const [oldKey,entry] of cache){
   if(cacheBytes<=maxCacheBytes)break;
   if(oldKey===key)continue;
   dropKey(oldKey);
  }
 }

 async function withSlot(run){
  if(active>=maxConcurrency)await new Promise(resolve=>waiting.push(resolve));
  active++;
  try{return await run();}
  finally{
   active--;
   const next=waiting.shift();
   if(next)next();
  }
 }

 async function shared(key,topic,run){
  const cached=cacheGet(key);
  if(cached)return {value:cached,cache:'hit'};
  if(inflight.has(key))return {value:await inflight.get(key),cache:'shared'};
  const promise=(async()=>{
   const value=await run();
   return value;
  })();
  inflight.set(key,promise);
  try{
   const value=await promise;
   return {value,cache:'miss'};
  }finally{
   inflight.delete(key);
  }
 }

 function unconfirmed(){return new ContentError('content_unconfirmed',503);}

 async function discussion(topicId,params={}){
  if(!authorized)throw unconfirmed();
  const query=validateDiscussionQuery(discussionParams(params));
  if(!query.ok)throw new ContentError(query.errors[0].code,400,query.errors[0]);
  const version=topicVersion(topicId);
  const key=epoch+':'+topicId+':'+version+':discussion:'+JSON.stringify(query.params);
  const {value,cache}=await shared(key,topicId,async()=>{
   const epochAt=epoch,versionAt=topicVersion(topicId);
   const body=await withSlot(()=>source.discussion(topicId,query.params));
   const check=validateDiscussion(body,{topicId,...query.params});
   if(!check.ok)throw new ContentError(check.errors[0].code,502,check.errors[0]);
   const response={
    topicId,
    posts:stripTokens(body.posts),
    nextCursor:body.nextCursor??null,
    totalPosts:body.totalPosts??check.count,
    contentEpoch:epochAt,
    contentVersion:versionAt
   };
   if(epochAt!==epoch||versionAt!==topicVersion(topicId))throw new ContentError('content_stale',409);
   cacheSet(key,topicId,response);
   return response;
  });
  return {...value,cache};
 }

 async function collectSample(topicId,params){
  const from=Number(params.from),to=Number(params.to);
  const span=Math.max(1,to-from);
  const records=[];
  const seen=new Set();
  let bytes=0,truncated=false,slices=0;
  for(let index=0;index<sampleSlices;index++){
   if(records.length>=sampleRecords||bytes>=sampleTextBytes){truncated=true;break;}
   const sliceFrom=from+Math.floor(span*index/sampleSlices);
   const sliceTo=index===sampleSlices-1?to:Math.min(to,from+Math.floor(span*(index+1)/sampleSlices)-1);
   if(sliceTo<sliceFrom)continue;
   slices++;
   let body;
   try{
    body=await withSlot(()=>source.discussion(topicId,{
     from:sliceFrom,to:sliceTo,viewpointId:params.viewpointId,emotionId:params.emotionId,sort:'time',limit:40
    }));
   }catch(error){
    if(error?.code==='topic_not_found')throw new ContentError('topic_not_found',404);
    throw error;
   }
   for(const record of walk(body.posts)){
    if(records.length>=sampleRecords||bytes>=sampleTextBytes){truncated=true;break;}
    if(!record?.recordId||seen.has(record.recordId))continue;
    if(record.occurredAt<sliceFrom||record.occurredAt>sliceTo)continue;
    if(params.viewpointId&&(record.viewpointId??null)!==params.viewpointId)continue;
    if(params.emotionId&&!emotionMatches(record.emotionId,params.emotionId))continue;
    seen.add(record.recordId);
    const text=typeof record.text==='string'?record.text:'';
    bytes+=Buffer.byteLength(text);
    records.push({recordId:record.recordId,tokens:analysisTokens(text),text,metrics:record.metrics??{},occurredAt:record.occurredAt,viewpointId:record.viewpointId??null,emotionId:record.emotionId??null});
   }
  }
  return {records,bytes,slices,truncated,from,to};
 }

 function sampleMeta(sample){
  return {
   from:sample.from,
   to:sample.to,
   records:sample.records.length,
   slices:sample.slices,
   truncated:sample.truncated,
   bytes:sample.bytes
  };
 }

 async function words(topicId,params={},topic=null){
  if(!authorized)throw unconfirmed();
  const query=validateDiscussionQuery(discussionParams({...params,limit:20}));
  if(!query.ok)throw new ContentError(query.errors[0].code,400,query.errors[0]);
  const version=topicVersion(topicId);
  const key=epoch+':'+topicId+':'+version+':words:'+(topic?.revision??0)+':'+JSON.stringify({from:query.params.from,to:query.params.to,viewpointId:query.params.viewpointId,emotionId:query.params.emotionId});
  const {value,cache}=await shared(key,topicId,async()=>{
   const epochAt=epoch,versionAt=topicVersion(topicId);
   const sample=await collectSample(topicId,query.params);
   const response={
    topicId,
    words:rankKeywords(sample.records,topic,keywordBackground),
    sample:sampleMeta(sample),
    contentEpoch:epochAt,
    contentVersion:versionAt
   };
   if(epochAt!==epoch||versionAt!==topicVersion(topicId))throw new ContentError('content_stale',409);
   cacheSet(key,topicId,response);
   return response;
  });
  return {...value,cache};
 }

 async function wordTree(topicId,params={}){
  if(!authorized)throw unconfirmed();
  const root=typeof params.root==='string'?params.root.trim():'';
  if(!root)throw new ContentError('invalid_request',400,{message:'root is required'});
  const query=validateDiscussionQuery(discussionParams({...params,limit:20}));
  if(!query.ok)throw new ContentError(query.errors[0].code,400,query.errors[0]);
  const version=topicVersion(topicId);
  const key=epoch+':'+topicId+':'+version+':tree:'+JSON.stringify({root,from:query.params.from,to:query.params.to,viewpointId:query.params.viewpointId,emotionId:query.params.emotionId});
  const {value,cache}=await shared(key,topicId,async()=>{
   const epochAt=epoch,versionAt=topicVersion(topicId);
   const sample=await collectSample(topicId,query.params);
   const tree=buildWordTree(sample.records.map(record=>({tokens:record.tokens,text:record.text})),normalizeWord(root),{depth:4,minCount:2,maxBranches:5,maxNodes:60});
   const response={
    topicId,
    root,
    count:tree.count,
    left:cleanTree(tree.left),
    right:cleanTree(tree.right),
    sample:sampleMeta(sample),
    contentEpoch:epochAt,
    contentVersion:versionAt
   };
   if(epochAt!==epoch||versionAt!==topicVersion(topicId))throw new ContentError('content_stale',409);
   cacheSet(key,topicId,response);
   return response;
  });
  return {...value,cache};
 }

 function status(){
  return {
   contentEpoch:epoch,
   authorized,
   topics:versions.size,
   cacheBytes,
   cacheEntries:cache.size,
   inflight:inflight.size
  };
 }

 return {discussion,words,wordTree,noteEvent,noteBatch,setAuthorization,resetSource,bump,status};
}

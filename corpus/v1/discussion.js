// Discussion pagination for the demo platform (V1-04). The page is bound to the
// query (topic, window, tags, sort) through an opaque cursor; ancestors are
// attached even when they fall outside the window, and revoked records are
// never returned.

import {emotionMatches} from '../../shared/dutir.js';

const DEFAULT_LIMIT=20;
const MAX_LIMIT=40;

const visible=record=>!record.revoked;

export function encodeCursor(query,offset){
 const bytes=new TextEncoder().encode(JSON.stringify({...query,offset}));
 return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

export function decodeCursor(cursor){
 if(typeof cursor!=='string'||!cursor)return null;
 try{
  const decoded=atob(cursor.replaceAll('-','+').replaceAll('_','/'));
  const parsed=JSON.parse(new TextDecoder().decode(Uint8Array.from(decoded,char=>char.charCodeAt(0))));
  return typeof parsed?.offset==='number'?parsed:null;
 }catch{return null;}
}

function matches(record,query){
 if(record.occurredAt<query.from||record.occurredAt>query.to)return false;
 if(query.viewpointId&&(record.viewpointId??null)!==query.viewpointId)return false;
 if(query.emotionId&&!emotionMatches(record.emotionId,query.emotionId))return false;
 return true;
}

function hotScore(record){
 return (record.metrics?.likes??0)+2*(record.metrics?.comments??0)+2*(record.metrics?.replies??0)+3*(record.metrics?.reposts??0);
}

function publicMetrics(record){
 const metrics={};
 if(record.layer==='post'){
  for(const key of ['views','likes','reposts','comments'])if(record.metrics?.[key]!==undefined)metrics[key]=record.metrics[key];
 }else if(record.layer==='comment'){
  for(const key of ['likes','replies'])if(record.metrics?.[key]!==undefined)metrics[key]=record.metrics[key];
 }else if(record.metrics?.likes!==undefined)metrics.likes=record.metrics.likes;
 return metrics;
}

function publicRecord(record,{includeTokens=true}={}){
 const output={
  recordId:record.recordId,
  parentId:record.parentId,
  layer:record.layer,
  occurredAt:record.occurredAt,
  viewpointId:record.viewpointId??null,
  emotionId:record.emotionId??null,
  text:record.text,
  contentRevision:record.contentRevision??1,
  metrics:publicMetrics(record)
 };
 if(includeTokens&&Array.isArray(record.tokens))output.tokens=record.tokens;
 return output;
}

export function discussionPage(records,{topicId=null,from,to,viewpointId,emotionId,sort='time',cursor=null,limit=DEFAULT_LIMIT,revoked=new Set(),includeTokens=true,through=Infinity}={}){
 const size=Math.max(1,Math.min(MAX_LIMIT,Number(limit)||DEFAULT_LIMIT));
 const query={topicId:topicId??records[0]?.topicId??null,from,to,viewpointId:viewpointId??null,emotionId:emotionId??null,sort}; const decoded=cursor?decodeCursor(cursor):null;
 if(cursor&&(!decoded||decoded.topicId!==query.topicId||decoded.from!==from||decoded.to!==to||
  (decoded.viewpointId??null)!==(query.viewpointId??null)||(decoded.emotionId??null)!==(query.emotionId??null)||decoded.sort!==sort))return {invalidCursor:true};
 const offset=decoded?.offset??0;
 const byId=new Map(records.map(record=>[record.recordId,record]));
 const allowed=record=>record.occurredAt<=through&&visible(record)&&!revoked.has(record.recordId);
 const matched=new Set();
 for(const record of records)if(allowed(record)&&matches(record,query))matched.add(record.recordId);
 const included=new Set();
 for(const id of matched){
  let current=byId.get(id);
  while(current&&allowed(current)){
   included.add(current.recordId);
   current=current.parentId?byId.get(current.parentId):null;
  }
 }
 const posts=records.filter(record=>record.layer==='post'&&included.has(record.recordId)&&allowed(record));
 posts.sort((a,b)=>sort==='hot'
  ?hotScore(b)-hotScore(a)||b.occurredAt-a.occurredAt||a.recordId.localeCompare(b.recordId)
  :b.occurredAt-a.occurredAt||a.recordId.localeCompare(b.recordId));
 const page=posts.slice(offset,offset+size);
 const childrenOf=new Map();
 for(const record of records){
  if(record.layer==='post'||!allowed(record))continue;
  const key=record.parentId;
  if(!childrenOf.has(key))childrenOf.set(key,[]);
  childrenOf.get(key).push(record);
 }
 const build=record=>{
  const output=publicRecord(record,{includeTokens});
  const children=(childrenOf.get(record.recordId)??[]).sort((a,b)=>a.occurredAt-b.occurredAt||a.recordId.localeCompare(b.recordId));
  if(record.layer==='post'){
   const comments=children.filter(child=>child.layer==='comment');
   if(comments.length)output.comments=comments.map(build);
  }else if(record.layer==='comment'){
   const replies=children.filter(child=>child.layer==='reply');
   if(replies.length)output.replies=replies.map(build);
  }
  return output;
 };
 const nextOffset=offset+page.length;
 return {
  topicId:query.topicId,
  posts:page.map(build),
  nextCursor:nextOffset<posts.length?encodeCursor(query,nextOffset):null,
  totalPosts:posts.length
 };
}

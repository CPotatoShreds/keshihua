// Pure mapping from the v1 public shapes to the shapes the existing overview
// and detail UI already consumes (V1-05). The server uses it to answer the
// legacy-compatible /api routes, and the frontend uses the same rules when it
// reads v1 fields directly.

import {overviewTopicColor} from '../shared/overview.js';

export const CLUSTER_COLORS=['#d77d63','#7897ad','#86a58c','#ac98b2','#b0bac0'];
export const DAY=86400000;

const UNLABELED=4;

export function clusterSlots(topic){
 const viewpoints=Array.isArray(topic?.viewpoints)?topic.viewpoints:[];
 const slots=viewpoints.slice(0,5).map((viewpoint,index)=>({
  id:viewpoint.id,
  title:viewpoint.label,
  color:CLUSTER_COLORS[index],
  words:[]
 }));
 while(slots.length<5){
  const index=slots.length;
  slots.push({
   id:'slot-'+index,
   title:index===Math.min(viewpoints.length,4)?'未标注':'—',
   color:CLUSTER_COLORS[index],
   words:[]
  });
 }
 return slots;
}

export function clusterIndex(topic,viewpointId){
 const viewpoints=Array.isArray(topic?.viewpoints)?topic.viewpoints:[];
 if(!viewpointId)return Math.min(viewpoints.length,UNLABELED);
 const index=viewpoints.findIndex(viewpoint=>viewpoint.id===viewpointId);
 return index>=0?index:Math.min(viewpoints.length,UNLABELED);
}

export function legacyTopic(topic,index,confirmedThrough){
 const clusters=clusterSlots(topic);
 return {
  id:topic.topicId,
  topicId:topic.topicId,
  slot:index,
  archetype:'platform',
  key:topic.topicId,
  title:topic.title,
  city:'',
  tags:topic.tags??[],
  description:topic.description??'',
  bornAt:topic.bornAt,
  endsAt:topic.closedAt??(confirmedThrough??topic.bornAt)+DAY,
  pulses:[],
  clusters,
  color:topic.color??overviewTopicColor(index),
  eventTitles:[],
  simulation:true,
  viewpoints:topic.viewpoints??[],
  emotionTaxonomy:topic.emotionTaxonomy??{id:'dutir',version:'1'}
 };
}

export function legacyValueMap(topic,map){
 const values=[0,0,0,0,0];
 for(const [key,value] of Object.entries(map??{})){
  const index=clusterIndex(topic,key==='unlabeled'?null:key);
  values[index]+=Number(value)||0;
 }
 return values;
}

function authorFor(recordId){
 let hash=2166136261;
 const text=String(recordId??'');
 for(let index=0;index<text.length;index++){hash^=text.charCodeAt(index);hash=Math.imul(hash,16777619);}
 return '用户'+String((hash>>>0)%10000).padStart(4,'0');
}

export function legacyRecord(record,topic){
 const metrics=record.metrics??{};
 const comments=(record.comments??[]).map(child=>legacyRecord(child,topic));
 const replies=(record.replies??[]).map(child=>legacyRecord(child,topic));
 return {
  id:record.recordId,
  author:authorFor(record.recordId),
  layer:record.layer,
  cluster:clusterIndex(topic,record.viewpointId),
  emotion:record.emotionId??'e21',
  time:record.occurredAt,
  text:record.text,
  tokens:record.tokens,
  metrics,
  contentRevision:record.contentRevision??1,
  ...(record.layer==='post'?{comments,commentTotal:metrics.comments??comments.length}:{}),
  ...(record.layer==='comment'?{replies,replyTotal:metrics.replies??replies.length}:{})
 };
}

export function legacyDiscussion(response,topic){
 return {
  posts:(response.posts??[]).map(post=>legacyRecord(post,topic)),
  next:response.nextCursor??null,
  totalPosts:response.totalPosts??0,
  corpus:{state:'live',source:'platform'},
  contentEpoch:response.contentEpoch,
  contentVersion:response.contentVersion
 };
}

function dominantCluster(topic,clusters){
 let best=null,bestValue=-1;
 for(const [key,value] of Object.entries(clusters??{})){
  const index=clusterIndex(topic,key==='unlabeled'?null:key);
  if(value>bestValue){bestValue=value;best=index;}
 }
 return best;
}

export function legacyWords(response,topic,opinion=null){
 return {
  words:(response.words??[]).map(word=>({
   word:word.word,
   value:word.value,
   cluster:dominantCluster(topic,word.clusters)??(opinion??0)
  })),
  records:[],
  corpus:{state:'live',source:'platform'},
  sample:response.sample,
  contentEpoch:response.contentEpoch,
  contentVersion:response.contentVersion
 };
}

export function legacyTree(response){
 const convert=node=>node&&({
  token:node.word??node.token,
  count:node.count??0,
  children:(node.children??[]).map(convert)
 });
 return {
  root:response.root,
  count:response.count??0,
  left:convert(response.left),
  right:convert(response.right),
  sample:response.sample,
  contentEpoch:response.contentEpoch,
  contentVersion:response.contentVersion
 };
}

export function legacyHeatPoint(point,topic){
 return {
  values:legacyValueMap(topic,point?.viewpoint),
  counts:legacyValueMap(topic,point?.viewpointRecent)
 };
}

export function emptyFrame(time,seq=0){
 return {seq,time,values:{}};
}

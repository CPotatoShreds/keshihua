import {discussionPage} from '../corpus/v1/discussion.js';
import {SUBJECT,STANCE,EMOTION,CONNECTIVE,AGREE,TAILS} from '../corpus/v1/phrases/generic.js';
import {emotionMatches} from '../shared/dutir.js';
import {analysisTokens} from '../shared/chinese-segmentation.js';
import {normalizeWord} from '../shared/corpus.js';
import {buildWordTree} from '../shared/word-tree.js';
import {backgroundTerms,rankKeywords} from '../server/v1/keywords.js';
import {legacyDiscussion,legacyTree,legacyWords} from './v1-adapter.js';
import {sampleOverviewHeat,sampleTopicHeatSeries} from './scrub-heat.js';

const cached=new Map();
function asset(name){
 let result=cached.get(name);
 if(!result){
  result=fetch('/replay/'+name+'.json.gz').then(async response=>{
   if(!response.ok||!response.body)throw Error('Replay asset unavailable');
   const bytes=new Uint8Array(await response.arrayBuffer());
   // Static hosts may provide Content-Encoding and let fetch decode it.
   if(bytes[0]===0x1f&&bytes[1]===0x8b){
    const decoded=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(decoded).json();
   }
   return JSON.parse(new TextDecoder().decode(bytes));
  }).catch(error=>{
   if(cached.get(name)===result)cached.delete(name);
   throw error;
  });
 }
 cached.delete(name);
 cached.set(name,result);
 if(cached.size>24)cached.delete(cached.keys().next().value);
 return result;
}

function indexes(times,from,to,limit){
 if(!times.length||from>times.at(-1)||to<times[0])return [];
 const first=times.findIndex(time=>time>=from);
 const last=times.findIndex(time=>time>=to);
 const start=Math.max(0,first-(times[first]>from?1:0));
 const end=last<0?times.length-1:last;
 const stride=Math.max(1,Math.ceil((end-start)/(limit-1)));
 const chosen=[];
 for(let i=start;i<end;i+=stride)chosen.push(i);
 chosen.push(end);
 return chosen;
}

function overviewRange(overview,from,to,limit){
 const segments=overview.segments.flatMap(segment=>{
  const chosen=indexes(segment.times,from,to,limit);
  if(!chosen.length)return [];
  return [{...segment,times:chosen.map(i=>segment.times[i]),
   series:Object.fromEntries(Object.entries(segment.series).map(([id,values])=>[id,chosen.map(i=>values[i])]))}];
 });
 return {...overview,from,to,segments};
}

function seriesRange(source,from,to,limit){
 const segments=source.segments.flatMap(segment=>{
  const chosen=indexes(segment.times,from,to,limit);
  if(!chosen.length)return [];
  return [Object.fromEntries(Object.entries(segment).map(([key,values])=>[key,Array.isArray(values)?chosen.map(i=>values[i]):values]))];
 });
 return {...source,segments};
}

const templates=[SUBJECT,STANCE,EMOTION,CONNECTIVE,AGREE,TAILS].flatMap(family=>Object.values(family).flat());
const background=backgroundTerms(templates);
function content(records,topic,action,params,from,to){
 const opinion=params.get('opinion'),emotionId=params.get('emotion')||undefined;
 const cluster=opinion!==null&&opinion!==''?topic.clusters[Number(opinion)]:null;
 const viewpointId=cluster&&!cluster.id.startsWith('slot-')?cluster.id:undefined;
 if(action==='discussion'){
  return legacyDiscussion(discussionPage(records,{topicId:topic.id,from,to,viewpointId,emotionId,
   sort:params.get('sort')==='time'?'time':'hot',cursor:params.get('cursor'),limit:params.get('limit'),includeTokens:false}),topic);
 }
 const matching=records.filter(row=>row.occurredAt>=from&&row.occurredAt<=to&&
  (!viewpointId||row.viewpointId===viewpointId)&&emotionMatches(row.emotionId,emotionId));
 const stride=Math.max(1,Math.ceil(matching.length/600));
 const sample=matching.filter((_,index)=>index%stride===0).map(record=>({...record,tokens:analysisTokens(record.text)}));
 if(action==='words')return legacyWords({words:rankKeywords(sample,topic,background)},topic);
 const root=params.get('root')??'';
 const tree=buildWordTree(sample,normalizeWord(root),{depth:4,minCount:2,maxBranches:5,maxNodes:60});
 const clean=node=>node&&{word:node.token,count:node.count,children:node.children.map(clean)};
 return legacyTree({root,count:tree.count,left:clean(tree.left),right:clean(tree.right)});
}

export async function replayFetch(input,{signal}={}){
 const {pathname,searchParams:params}=new URL(input,location.origin);
 const snapshot=await asset('snapshot');
 signal?.throwIfAborted();
 if(pathname==='/api/snapshot')return Response.json(snapshot);
 const through=snapshot.heatState.through;
 const from=Math.max(snapshot.retentionStart,Number(params.get('from'))||snapshot.retentionStart);
 const to=Math.min(through,Number(params.get('to'))||through);
 const limit=Math.max(2,Math.min(4000,Number(params.get('points'))||2000));
 const revision=params.get('revision')==='original'?'original':'latest';
 if(pathname==='/api/heat/preview'||pathname==='/api/heat/history'||pathname==='/api/heat/series'){
  const id=params.get('topicId');
  if(id&&!snapshot.topics.some(topic=>topic.id===id))return new Response(null,{status:404});
  const raw=id&&await asset(id+'-'+revision);
  if(pathname==='/api/heat/series'){
   if(!raw)return new Response(null,{status:400});
   return Response.json(seriesRange(raw,from,to,limit));
  }
  if(params.has('at')){
   const time=Number(params.get('at'));
   if(raw){
    const sample=sampleTopicHeatSeries(raw,time);
    return Response.json({time,available:!!sample,coverage:raw.coverage,historyRevision:snapshot.heatState.historyRevision,
     values:sample?{[id]:sample.values}:{},counts:sample?{[id]:sample.counts}:{},emotions:sample?{[id]:sample.emotions}:{}});
   }
   const offset=time-(snapshot.replay.start??snapshot.retentionStart);
   const day=Math.max(0,Math.min(6,Math.floor(offset/86_400_000)));
   const preview=await asset(snapshot.replay.version?'overview-'+day:'overview');
   const sampled=sampleOverviewHeat(preview,time,snapshot.heatState);
   const topicHeat=Object.fromEntries(Object.entries(sampled??{}).map(([key,value])=>[key,value.heat]));
   return Response.json({time,available:!!sampled,topicHeat,values:Object.fromEntries(Object.keys(topicHeat).map(key=>[key,[]]))});
  }
  const preview=await asset('overview');
  return Response.json(overviewRange(preview,from,to,limit));
 }
 const match=pathname.match(/^\/api\/topic\/([^/]+)\/(words|word-tree|discussion)$/);
 const topic=match&&snapshot.topics.find(item=>item.id===decodeURIComponent(match[1]));
 if(!topic)return new Response(null,{status:404});
 const records=await asset(topic.id+'-discussion');
 signal?.throwIfAborted();
 return Response.json(content(records,topic,match[2],params,from,to));
}

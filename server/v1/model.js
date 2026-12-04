// v1 heat model. Reference calculator for the
// event-sourced store: exact event times, 30-minute half-life, one score per
// event added to topic total, viewpoint and emotion buckets, and the documented
// display factor. Original values freeze when a second is first confirmed; the
// latest revision keeps applying corrections.

import {HEAT_DISPLAY_SCALE,recordBase} from '../../shared/heat.js';

export const PROJECTOR_VERSION='v1-projector-1';
export const HALF_LIFE=30*60000;
export const DECAY=Math.LN2/HALF_LIFE;
export const UNLABELED='unlabeled';
export const SEGMENT_ZERO='segment-0';

export const decay=value=>Math.exp(-DECAY*value);
export const round=value=>Math.round(value);

export function correctionPoints(change){
 if(change.metric==='publications')return recordBase(change.layer)*change.delta;
 if(change.metric==='views')return change.delta/100;
 if(change.metric==='reposts')return 5*change.delta;
 return change.delta;
}

// Returns the anonymous numeric deltas an event contributes. No text, no
// identifiers beyond the stable topic/record keys the contract requires.
export function deltasFor(event){
 const data=event.data??{};
 if(event.type==='record.published'){
  return [{
   topicId:data.topicId,
   time:event.occurredAt,
   viewpointId:data.viewpointId??null,
   emotionId:data.emotionId??null,
   heat:HEAT_DISPLAY_SCALE*recordBase(data.layer),
   publications:1
  }];
 }
 if(event.type==='interaction.delta'){
  const points=data.metric==='views'?data.delta/100:data.metric==='reposts'?5*data.delta:data.delta;
  return [{
   topicId:data.topicId,
   time:event.occurredAt,
   viewpointId:data.viewpointId??null,
   emotionId:data.emotionId??null,
   heat:HEAT_DISPLAY_SCALE*points,
   publications:0
  }];
 }
 if(event.type==='metric.corrected'){
  return (data.changes??[]).map(change=>({
   topicId:change.topicId,
   time:change.effectiveAt,
   viewpointId:change.viewpointId??null,
   emotionId:change.emotionId??null,
   heat:HEAT_DISPLAY_SCALE*correctionPoints(change),
   publications:change.metric==='publications'?change.delta:0
  }));
 }
 return [];
}

export function emptyPoint(){
 return {heat:0,viewpoint:{},emotion:{},publications:0,viewpointPublications:{},viewpointRecent:{},emotionPublications:{}};
}

// Exact heat at one instant from (time, heat) anchors. An event at T+999 never
// leaks into the second point at T because anchors keep the exact event time.
export function pointValues(anchors,at,windowMs=3600000){
 let heat=0,publications=0;
 const viewpoint=new Map(),emotion=new Map();
 const viewpointPublications=new Map(),viewpointRecent=new Map(),emotionPublications=new Map();
 for(const row of anchors){
  if(row.time>at)continue;
  const value=row.heat*decay(at-row.time);
  const published=row.publications??0;
  heat+=value;
  publications+=published;
  const viewpointKey=row.viewpoint??UNLABELED,emotionKey=row.emotion??UNLABELED;
  viewpoint.set(viewpointKey,(viewpoint.get(viewpointKey)??0)+value);
  emotion.set(emotionKey,(emotion.get(emotionKey)??0)+value);
  viewpointPublications.set(viewpointKey,(viewpointPublications.get(viewpointKey)??0)+published);
  emotionPublications.set(emotionKey,(emotionPublications.get(emotionKey)??0)+published);
  if(row.time>at-windowMs)viewpointRecent.set(viewpointKey,(viewpointRecent.get(viewpointKey)??0)+published);
 }
 const output=emptyPoint();
 output.heat=round(heat);
 output.publications=publications;
 for(const [key,value] of viewpoint)output.viewpoint[key]=round(value);
 for(const [key,value] of emotion)output.emotion[key]=round(value);
 output.viewpointPublications=Object.fromEntries(viewpointPublications);
 output.viewpointRecent=Object.fromEntries(viewpointRecent);
 output.emotionPublications=Object.fromEntries(emotionPublications);
 return output;
}

// One pass over anchors for a sorted list of sample times. Rows after a sample
// are not included, so every value equals pointValues(anchors,time).heat.
export function buildSeries(anchors,times){
 return projectHeatSamples(anchors,times).values;
}

export function projectHeatSamples(anchors,times,heat=0,clock=null){
 const output=[];
 let index=0,lastHeat=0;
 for(const time of times){
  while(index<anchors.length&&anchors[index].time<=time){
   const row=anchors[index];
   if(clock===null)clock=row.time;
   if(row.time>clock){heat*=decay(row.time-clock);clock=row.time;}
   heat+=row.heat;
   index++;
  }
  lastHeat=clock===null?0:heat*decay(Math.max(0,time-clock));
  output.push(round(lastHeat));
 }
 return {values:output,heat:lastHeat};
}

export function recentPublications(anchors,at,windowMs){
 let count=0;
 for(const row of anchors)if(row.time<=at&&row.time>at-windowMs)count+=row.publications??0;
 return count;
}

// One pass over anchors to produce per-viewpoint heat and sliding publication
// counts at each frame time. Used by the public snapshot so the double ring has
// exact shares without re-reading the database per topic and frame.
export function buildFrameSeries(anchors,times,windowMs=3600000,includeEmotions=false){
 const viewpoints=new Set(anchors.map(row=>row.viewpoint??UNLABELED));
 const heat=new Map(),recent=new Map(),queue=[];
 const heatOut={},publicationOut={};
 for(const viewpoint of viewpoints){heatOut[viewpoint]=[];publicationOut[viewpoint]=[];}
 const emotionHeat=includeEmotions?new Map():null,emotions=[];
 function advance(time){
  if(clock===null||time<=clock)return;
  const factor=decay(time-clock);
  for(const [key,value] of heat)heat.set(key,value*factor);
  if(emotionHeat)for(const [key,value] of emotionHeat)emotionHeat.set(key,value*factor);
  clock=time;
 }
 let clock=null,index=0,queueIndex=0;
 for(const time of times){
  while(index<anchors.length&&anchors[index].time<=time){
   const row=anchors[index++];
   if(clock===null)clock=row.time;
   advance(row.time);
   const viewpoint=row.viewpoint??UNLABELED;
   heat.set(viewpoint,(heat.get(viewpoint)??0)+row.heat);
   if(emotionHeat){
    const emotion=row.emotion??UNLABELED;
    emotionHeat.set(emotion,(emotionHeat.get(emotion)??0)+row.heat);
   }
   recent.set(viewpoint,(recent.get(viewpoint)??0)+(row.publications??0));
   queue.push(row);
  }
  advance(time);
  while(queueIndex<queue.length&&queue[queueIndex].time<=time-windowMs){
   const row=queue[queueIndex++];
   const viewpoint=row.viewpoint??UNLABELED;
   recent.set(viewpoint,Math.max(0,(recent.get(viewpoint)??0)-(row.publications??0)));
  }
  for(const viewpoint of viewpoints){
   heatOut[viewpoint].push(round(heat.get(viewpoint)??0));
   publicationOut[viewpoint].push(recent.get(viewpoint)??0);
  }
  if(emotionHeat)emotions.push(Object.fromEntries([...emotionHeat].map(([id,value])=>[id,round(value)])));
 }
 return {times,heat:heatOut,publications:publicationOut,...(emotionHeat?{emotions}:{})};
}

export function ratio(part,total){
 return total>0?Math.round(part/total*1000)/10:0;
}

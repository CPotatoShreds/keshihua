const MINUTE=60000;
const WINDOW=7*86400000;
const MAX_SAMPLES=1250000;

function sampleTimes(from,to,step){
 const times=[from];
 for(let time=(Math.floor(from/step)+1)*step;time<to;time+=step)times.push(time);
 if(to>from)times.push(to);
 return times;
}

// Keep unrounded heat at the last confirmed sample so extending the preview
// reads only the new anchors. A correction rebuilds it from the durable log.
export function createOverviewPreview({store,status,topics,log}){
 let current=null,running=null,warmAgain=false;

 function target(){
  const state=status(),through=state.confirmedThrough;
  if(!Number.isSafeInteger(through)||!state.coverage?.segments.length)return null;
  const ids=topics().map(topic=>topic.topicId);
  const step=MINUTE*Math.max(1,Math.ceil(WINDOW/MINUTE*ids.length/MAX_SAMPLES));
  const revision=state.revision??0;
  const source=JSON.stringify([state.sourceId,state.streamId,revision,step]);
  const cutoff=Math.floor((through-WINDOW)/step)*step;
  const segments=state.coverage.segments.map(segment=>({
   id:segment.segmentId,
   from:Math.max(cutoff,Math.ceil(segment.from/1000)*1000),
   to:Math.floor(Math.min(through,segment.to??through)/1000)*1000
  })).filter(segment=>segment.from<=segment.to);
  const key=JSON.stringify([source,ids,segments.map(({id,from,to})=>[id,from,Math.floor(to/step)])]);
  return {key,source,revision,segments,ids,step};
 }

 async function build(input){
  const sections=[];
  for(const {id,from,to} of input.segments){
   const old=current?.input.source===input.source?current.sections.find(section=>section.id===id):null;
   const times=sampleTimes(from,to,input.step);
   const offset=old?.times.indexOf(from)??-1;
   const oldEdge=old?.times.at(-1);
   const after=offset>=0&&oldEdge<=to?oldEdge:null;
   let prefix=0;
   if(after!==null)while(prefix<times.length&&times[prefix]<=after)prefix++;
   const tail=times.slice(prefix);
   const series=new Map();
   for(const topicId of input.ids){
    const before=after===null?null:old.series.get(topicId);
    const next=before&&tail.length===0?before:await store.readPreview({
     segmentId:id,topicId,times:before?tail:times,after:before?after:null,heat:before?.heat,revision:input.revision
    });
    if(!next)return null;
    const values=before?before.values.slice(offset,offset+prefix).concat(tail.length?next.values:[]):next.values;
    series.set(topicId,{heat:next.heat,values});
   }
   sections.push({id,times,series});
  }
  return {input,sections};
 }

 function refresh(){
  if(running)return running;
  const input=target();
  if(!input||current?.input.key===input.key)return null;
  running=build(input).then(result=>{
   if(result&&target()?.source===result.input.source)current=result;
  }).finally(()=>{
   running=null;
   if(warmAgain){warmAgain=false;warm();}
  });
  return running;
 }

 async function read({from,to,points}){
  await refresh();
  // A historical correction can land while the earlier projection is being built.
  if(current?.input.source!==target()?.source)await refresh();
  const segments=[];
  const usable=current?.input.source===target()?.source?current:null;
  for(const section of usable?.sections??[]){
   const {times,series}=section;
   if(times[0]>to||times.at(-1)<from)continue;
   let first=times.findIndex(time=>time>=from);
   if(first>0&&times[first]>from)first--;
   const right=times.findIndex(time=>time>=to);
   const last=right<0?times.length-1:right;
   const stride=Math.max(1,Math.ceil((last-first)/(points-1)));
   const indexes=[];
   for(let index=first;index<last;index+=stride)indexes.push(index);
   indexes.push(last);
   segments.push({segmentId:section.id,times:indexes.map(index=>times[index]),
    series:Object.fromEntries([...series].map(([id,entry])=>[id,indexes.map(index=>entry.values[index])]))});
  }
  return {segments,from,to,step:usable?.input.step,average:false,historyRevision:usable?.input.revision??status().revision??0};
 }

 function warm(){
  if(running){warmAgain=true;return;}
  refresh()?.catch(error=>log('[v1-preview] '+error.message));
 }

 return {read,warm};
}

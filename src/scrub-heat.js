export function interpolateEmotions(before,after,fraction){
 const keys=new Set([...Object.keys(before??{}),...Object.keys(after??{})]);
 return Object.fromEntries([...keys].map(id=>{
  const first=before?.[id]??0,last=after?.[id]??0;
  return [id,first+(last-first)*fraction];
 }));
}

function bracket(length,timeAt,time){
 let low=0,high=length-1;
 while(low<high){
  const middle=Math.ceil((low+high)/2);
  if(timeAt(middle)<=time)low=middle;
  else high=middle-1;
 }
 const next=Math.min(length-1,low+1),start=timeAt(low),end=timeAt(next);
 return [low,next,end===start?0:Math.max(0,Math.min(1,(time-start)/(end-start)))];
}

export function sampleTopicHeatSeries(series,time){
 for(const part of series?.segments??(series?[series]:[])){
  const rows=part.heat;
  if(!rows?.length)continue;
  const timeAt=i=>part.times?.[i]??part.start+i*part.step;
  if(time<timeAt(0)||time>timeAt(rows.length-1))continue;
  const [a,b,fraction]=bracket(rows.length,timeAt,time);
  const blend=(before,after)=>rows[a].map((_,i)=>{
   const first=before?.[i]??0,last=after?.[i]??0;
   return first+(last-first)*fraction;
  });
  return {
   values:blend(rows[a],rows[b]),
   counts:blend(part.counts?.[a],part.counts?.[b]),
   ...(part.emotions?{emotions:interpolateEmotions(part.emotions[a],part.emotions[b],fraction)}:{})
  };
 }
 return null;
}

export function bubbleHeatValues(selection){
 return Object.fromEntries(Object.entries(selection?.values??{}).map(([id,clusters])=>[
  id,{heat:selection.topicHeat?.[id]??clusters.reduce((sum,value)=>sum+value,0)}
 ]));
}

export function hasHeatCoverage(latest,time){
 const segments=latest?.coverage?.segments;
 return !segments?.length||segments.some(segment=>time>=segment.from&&time<=(segment.to??latest.through));
}

export function sampleOverviewHeat(preview,time,live){
 const segment=preview?.segments?.findLast(({times})=>times.length&&time>=times[0]&&time<=times.at(-1));
 if(!segment){
  const edge=live?.through;
  const active=live?.coverage?.segments?.findLast(item=>item.to===null&&time>=item.from);
  const tail=preview?.segments?.find(item=>item.segmentId===active?.segmentId);
  const end=tail?.times.at(-1);
  if(!(end<time&&time<=edge&&edge-end<=preview.step))return null;
  const latest=bubbleHeatValues(live),fraction=(time-end)/(edge-end);
  return Object.fromEntries(Object.entries(tail.series).map(([id,values])=>[
   id,{heat:values.at(-1)+((latest[id]?.heat??0)-values.at(-1))*fraction}
  ]));
 }
 const {times,series}=segment;
 const [before,after,fraction]=bracket(times.length,index=>times[index],time);
 return Object.fromEntries(Object.entries(series).map(([id,values])=>[
  id,{heat:values[before]+(values[after]-values[before])*fraction}
 ]));
}

export function placeMilestones(events,x,left,right){
 const gap=9;
 const lanes=[left-gap,left-gap];
 return events.map(event=>{
  const anchor=x(event.time);
  const width=Math.min(244,Math.max(184,92+13*event.title.length));
  const labelLeft=Math.max(left,Math.min(right-width,anchor-width/2));
  const lane=right-left<width?-1:lanes.findIndex(edge=>labelLeft>=edge+gap);
  if(lane>=0)lanes[lane]=labelLeft+width;
  return {event,anchor,labelLeft,lane,width};
 });
}

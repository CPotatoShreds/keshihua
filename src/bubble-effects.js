import {useEffect,useRef} from 'react';
import {FUSION_CONTACT_MS,FUSION_DESIGNS} from './bubble-fusion.js';
import {segmentDistance} from './bubble-geometry.js';

const DURATION=FUSION_CONTACT_MS+FUSION_DESIGNS.spread.duration;
const TURNS=[0,1,-1,2,-2,3,-3,4,-4,5,-5,6].map(step=>step*Math.PI/6);

export function risingBubbleIds(before,after){
 return Object.entries(after).flatMap(([id,heat])=>{
  const previous=before[id],gain=heat-previous;
  return previous>0&&gain>=Math.max(3000,previous*.01)?[{id,gain}]:[];
 }).sort((a,b)=>b.gain-a.gain||a.id.localeCompare(b.id)).slice(0,3).map(({id})=>id);
}

export function bubbleFusionApproach(target,nodes,width,height){
 if(!target||target.r<20)return null;
 const drop=Math.min(20,target.r*.30),wideGap=Math.max(32,Math.min(54,target.r*.8));
 const outward=Math.atan2(target.y-height/2,target.x-width/2);
 const inside=({x,y})=>x-drop>=8&&x+drop<=width-8&&y-drop>=8&&y+drop<=height-8;
 for(const gap of [wideGap,24])for(const turn of TURNS){
  const angle=outward+turn;
  const point=distance=>({x:target.x+Math.cos(angle)*distance,y:target.y+Math.sin(angle)*distance});
  const contact=point(target.r+drop),start=point(target.r+drop+gap);
  if(!inside(start)||!inside(contact))continue;
  if(nodes.some(node=>node.id!==target.id&&segmentDistance(node,start,contact)<node.r+drop+3))continue;
  return {angle,drop,gap};
 }
 return null;
}

export function useBubbleFusions({topics,values,time,scope,enabled,nodes,width,height}){
 const baseline=useRef(null);
 const active=useRef(new Map());
 const scene=useRef(null);
 scene.current={nodes,width,height};
 useEffect(()=>{
  if(!enabled){baseline.current=null;active.current.clear();return;}
  const previous=baseline.current;
  if(previous&&previous.scope===scope&&previous.time===time)return;
  const heat=Object.fromEntries(topics.map(({id})=>[id,values[id]?.heat??0]));
  baseline.current={scope,time,heat};
  if(!previous||previous.scope!==scope||time<=previous.time){active.current.clear();return;}
  const now=performance.now();
  const {nodes,width,height}=scene.current;
  for(const [id,motion] of active.current)if(now-motion.started>=DURATION)active.current.delete(id);
  for(const id of risingBubbleIds(previous.heat,heat)){
   if(active.current.size>=3)break;
   if(active.current.has(id))continue;
   const approach=bubbleFusionApproach(nodes.find(node=>node.id===id),nodes,width,height);
   if(approach)active.current.set(id,{...approach,started:now});
  }
 },[topics,values,time,scope,enabled]);
 return enabled&&baseline.current?.scope===scope?active.current:null;
}

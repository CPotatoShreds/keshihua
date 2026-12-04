import {useEffect,useRef,useState} from 'react';
import {layoutGap,packTopics,bubbleSceneAspect,bubbleLayoutTargets,approachLayout,separateOverlaps} from './bubble-world';
import {approachBubbleRadius,BUBBLE_FLIGHT_MS,liveBubbleEntrants} from './overview-bubbles';

export function useBubbleLayout(items,{width,height,scale,time,scrubbing,scope,reduced,live,admissions}){
 const latest=useRef(null);latest.current={items,width,height,scale,time,scrubbing,scope,reduced,live,admissions};
 const [view,setView]=useState({nodes:[],epoch:0,flights:new Map()});
 const forceLayout=import.meta.env.DEV&&typeof location!=='undefined'&&new URLSearchParams(location.search).has('qa');
 useEffect(()=>{
  let raf,last=0,layout=[],targets=[],signature='',oldAspect=0,oldScope=null,oldTime=null,holdUntil=0,solveAt=0,epoch=0;
  let known=null,entryCount=0;
  const flying=new Map();
  const frame=now=>{
   if(document.hidden&&!forceLayout){last=now;raf=requestAnimationFrame(frame);return;}
   const p=latest.current,dt=last?Math.min(50,now-last)/1000:0;last=now;
   const aspect=bubbleSceneAspect(p.width,p.height),reset=oldScope!==p.scope||Math.abs(oldAspect-aspect)>.12;
   const animateLive=p.live&&!p.scrubbing&&!p.reduced&&!reset;
   if(!animateLive)flying.clear();
   let items=p.items;
   if(animateLive&&known){
    const active=new Set(items.map(n=>n.id));
    for(const id of liveBubbleEntrants(known,p.admissions)){
     if(active.has(id))flying.set(id,{started:now,side:entryCount++%2?'right':'left'});
    }
    const previous=new Map(layout.map(n=>[n.id,n]));
    items=items.map(n=>({...n,r:approachBubbleRadius(previous.get(n.id)?.r??n.r,n.r,dt,p.scale)}));
    for(const prior of layout){
     if(active.has(prior.id)||flying.has(prior.id))continue;
     const r=approachBubbleRadius(prior.r,0,dt,p.scale);
     if(r>0)items.push({...prior,r,retiring:true});
    }
   }
   // Entering live mode establishes a baseline. Only later admissions fly in.
   known=p.live&&!p.scrubbing?p.admissions:null;
   const key=JSON.stringify(items.map(n=>n.id).sort());
   if(oldTime!==null&&Math.abs(p.time-oldTime)>1000)holdUntil=now+180;oldTime=p.time;
   const hold=p.scrubbing||now<holdUntil;
   if(reset){layout=bubbleLayoutTargets(packTopics(items,aspect),aspect);targets=layout;epoch++;oldAspect=aspect;oldScope=p.scope;signature=key;solveAt=now+500;}
   else{
    if(key!==signature){layout=packTopics(items,aspect,new Map(layout.map(n=>[n.id,n])));signature=key;solveAt=0;}
    else{
     const latestItems=new Map(items.map(n=>[n.id,n]));
     layout=layout.map(({id,x,y})=>({...latestItems.get(id),x,y}));
    }
    if(now>=solveAt){targets=bubbleLayoutTargets(layout,aspect);solveAt=now+180;}
    layout=approachLayout(layout,targets,hold?dt*.35:dt,p.scale,p.reduced);
    // Never freeze collision correction: current radii must fit even with the pointer held.
    layout=separateOverlaps(layout,Math.min(layoutGap(layout),4/Math.max(.025,p.scale)));
   }
   const flights=new Map();
   for(const [id,flight] of flying){
    const progress=(now-flight.started)/BUBBLE_FLIGHT_MS;
    if(progress<1)flights.set(id,{side:flight.side,progress});
    else flying.delete(id);
   }
   setView({nodes:layout,epoch,flights});raf=requestAnimationFrame(frame);
  };raf=requestAnimationFrame(frame);return()=>cancelAnimationFrame(raf);
 },[]);
 return view;
}

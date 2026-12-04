import {useLayoutEffect,useMemo,useRef,useState} from 'react';

export function compositionShares(values){
 const weights=values.map(value=>Math.max(0,value||0));
 const total=weights.reduce((sum,value)=>sum+value,0);
 return total>0?weights.map(value=>value/total):[];
}

export function approachShares(current,target,elapsed){
 if(!target.length||current.length!==target.length)return target;
 const blend=1-Math.exp(-elapsed/48);
 const next=target.map((value,index)=>current[index]+(value-current[index])*blend);
 return next.every((value,index)=>Math.abs(value-target[index])<.0002)?target:next;
}

export function useCompositionShares(values,reduced){
 const target=useMemo(()=>compositionShares(values),[values]);
 const [shown,setShown]=useState(target);
 const current=useRef(target),goal=useRef(target),frame=useRef(null);
 useLayoutEffect(()=>{
  goal.current=target;
  if(reduced||current.current.length!==target.length){
   if(frame.current!==null)cancelAnimationFrame(frame.current);
   frame.current=null;
   current.current=target;
   setShown(target);
   return;
  }
  if(frame.current!==null||current.current.every((value,index)=>value===target[index]))return;
  let previous=performance.now();
  const tick=now=>{
   const next=approachShares(current.current,goal.current,Math.max(0,now-previous));
   previous=now;
   current.current=next;
   setShown(next);
   frame.current=next===goal.current?null:requestAnimationFrame(tick);
  };
  frame.current=requestAnimationFrame(tick);
 },[target,reduced]);
 useLayoutEffect(()=>()=>{
  if(frame.current!==null)cancelAnimationFrame(frame.current);
  frame.current=null;
 },[]);
 return reduced||shown.length!==target.length?target:shown;
}

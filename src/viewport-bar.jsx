import React,{useRef} from 'react';
import {formatDateTime} from './live';

const MIN_THUMB=12;
const clampFraction=value=>Math.max(0,Math.min(1,value));

export function ViewportBar({oldest,edge,end,span,onPan}){
 const thumb=useRef(null),drag=useRef(null);
 const total=edge-oldest,movable=Math.max(0,total-span),start=Math.max(oldest,end-span);
 const width=clampFraction(span/total),progress=movable?clampFraction((start-oldest)/movable):0;
 const disabled=!movable||!onPan;
 const panTo=(bar,clientX,grab)=>{
  const bounds=bar.getBoundingClientRect(),thumbWidth=thumb.current.getBoundingClientRect().width;
  const travel=bounds.width-thumbWidth;
  if(travel>0)onPan(oldest+span+clampFraction((clientX-bounds.left-grab*thumbWidth)/travel)*movable);
 };
 const down=e=>{
  if(disabled||e.button!==0)return;
  const bounds=thumb.current.getBoundingClientRect(),hit=e.target===thumb.current;
  drag.current={id:e.pointerId,grab:hit?clampFraction((e.clientX-bounds.left)/bounds.width):.5};
  e.currentTarget.setPointerCapture(e.pointerId);
  if(!hit)panTo(e.currentTarget,e.clientX,.5);
 };
 const move=e=>{
  if(!disabled&&drag.current?.id===e.pointerId)panTo(e.currentTarget,e.clientX,drag.current.grab);
 };
 const up=e=>{
  if(drag.current?.id!==e.pointerId)return;
  drag.current=null;
  if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);
 };
 const key=e=>{
  if(disabled)return;
  const targets={ArrowLeft:end-span*.2,ArrowRight:end+span*.2,Home:oldest+span,End:edge};
  if(targets[e.key]===undefined)return;
  e.preventDefault();
  onPan(targets[e.key]);
 };
 return <div className="viewport-shell">
  <div className="viewport-bar" role="scrollbar" aria-label="时间视口" aria-orientation="horizontal"
   aria-disabled={disabled} aria-valuemin={Math.round(oldest)} aria-valuemax={Math.round(edge-span)} aria-valuenow={Math.round(start)}
   aria-valuetext={formatDateTime(start)} tabIndex={disabled?-1:0}
   onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onKeyDown={key}>
   <span className="viewport-track"/>
   <span ref={thumb} className="viewport-thumb" style={{
    width:`max(min(100%, ${MIN_THUMB}px), ${width*100}%)`,
    left:`min(${progress*(1-width)*100}%, calc(${progress*100}% - ${progress*MIN_THUMB}px))`
   }}/>
  </div>
 </div>;
}

import {segmentDistance} from './bubble-geometry.js';
import {HEAT_DISPLAY_SCALE} from '../shared/heat.js';

// Keep the same radius for the same raw heat after the display calibration.
export const radiusFor=v=>100*Math.sqrt(Math.max(0,v)/(100000*HEAT_DISPLAY_SCALE));
export const clampZoom=k=>Math.max(.025,Math.min(16,k));
export function zoomAt(c,p,f){const k=clampZoom(c.k*f),ratio=k/c.k;return {k,x:p.x-(p.x-c.x)*ratio,y:p.y-(p.y-c.y)*ratio};}
const typicalRadius=nodes=>{
 const sizes=nodes.map(node=>node.r).filter(radius=>radius>0).sort((a,b)=>a-b);
 return sizes[Math.floor(sizes.length/2)]??0;
};
export const layoutGap=nodes=>typicalRadius(nodes)*.19;
const extent=ns=>({left:Math.min(...ns.map(n=>n.x-n.r)),right:Math.max(...ns.map(n=>n.x+n.r)),top:Math.min(...ns.map(n=>n.y-n.r)),bottom:Math.max(...ns.map(n=>n.y+n.r))});
export const bubbleSceneAspect=(width,height)=>width>0&&height>0?width/height:1;
// Initial packing and births use current radii. Retained centers are never reseeded.
export function packTopics(items,aspect=1,previous=new Map()){
 if(!items.length)return [];
 aspect=Math.max(.35,Math.min(4,aspect));
 const padding=layoutGap(items);
 const placed=items.filter(q=>previous.has(q.id)).map(q=>({...q,x:previous.get(q.id).x,y:previous.get(q.id).y}));
 for(const q of items.filter(q=>!previous.has(q.id)).sort((a,b)=>b.r-a.r||a.id.localeCompare(b.id))){
  let best=null,score=Infinity;
  const candidates=placed.length?placed.flatMap(a=>Array.from({length:48},(_,i)=>{const angle=i*Math.PI/24,d=a.r+q.r+padding*1.025;return {x:a.x+Math.cos(angle)*d,y:a.y+Math.sin(angle)*d};})):[{x:0,y:0}];
  for(const p of candidates){
   if(placed.some(a=>Math.hypot(a.x-p.x,a.y-p.y)<a.r+q.r+padding))continue;
   const box=extent([...placed,{...q,...p}]),width=box.right-box.left,height=box.bottom-box.top;
   const value=Math.max(width/aspect,height)+.04*(width/aspect+height)+.0001*Math.hypot(p.x,p.y);
   if(value<score){score=value;best=p;}
  }
  placed.push({...q,...(best||{x:Math.max(0,...placed.map(n=>n.x+n.r))+q.r+padding,y:0})});
 }
 if(!previous.size){const box=extent(placed),cx=(box.left+box.right)/2,cy=(box.top+box.bottom)/2;placed.forEach(n=>{n.x-=cx;n.y-=cy;});}
 return placed;
}
// Collision correction is a geometric constraint, including during scrubbing.
// It is intentionally separate from speed-limited decorative rearrangement.
export function separateOverlaps(nodes,padding=0){
 const out=nodes.map(n=>({...n}));
 const typical=typicalRadius(out),floor=(typical*.4)**2,epsilon=Math.max(padding,typical,1e-6)*1e-5;
 for(let pass=0;pass<160;pass++){
  let penetration=0;
  for(let i=0;i<out.length;i++)for(let j=i+1;j<out.length;j++){
   const a=out[i],b=out[j],dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy),need=a.r+b.r+padding;
   if(d>=need)continue;
   penetration=Math.max(penetration,need-d);
   const angle=(i*2.399963+j*1.618),ux=d>1e-8?dx/d:Math.cos(angle),uy=d>1e-8?dy/d:Math.sin(angle);
   const wa=(b.r*b.r+floor)/(a.r*a.r+b.r*b.r+2*floor)||.5,push=need-d+epsilon;
   a.x-=ux*push*wa;a.y-=uy*push*wa;b.x+=ux*push*(1-wa);b.y+=uy*push*(1-wa);
  }
  if(penetration<epsilon)break;
 }
 return out;
}
const centerOf=(ns,floor=1600)=>{const mass=ns.reduce((s,n)=>s+n.r*n.r+floor,0)||1;return {x:ns.reduce((s,n)=>s+n.x*(n.r*n.r+floor),0)/mass,y:ns.reduce((s,n)=>s+n.y*(n.r*n.r+floor),0)/mass};};
// Larger circles gravitate inward; small circles seek the outer silhouette,
// instead of fitting into the cavities between the large circles.
export function compactTargets(nodes,aspect=1){
 if(nodes.length<2)return nodes.map(n=>({...n}));
 let out=nodes.map(n=>({...n}));
 const typical=typicalRadius(nodes),floor=(typical*.4)**2,padding=layoutGap(nodes);
 const ratio=Math.max(.5,Math.min(3,aspect)),origin=centerOf(out,floor),maxR=Math.max(...out.map(n=>n.r));
 if(maxR===0)return out;
 // Space the smaller circles around the core while keeping their angular order.
 const small=out.filter(n=>n.r<maxR*.55).map(n=>({
  id:n.id,angle:Math.atan2(n.y-origin.y,(n.x-origin.x)/ratio)
 })).sort((a,b)=>a.angle-b.angle||a.id.localeCompare(b.id));
 const step=2*Math.PI/Math.max(1,small.length);
 const offsets=small.map((n,i)=>n.angle-i*step);
 const phase=Math.atan2(offsets.reduce((s,a)=>s+Math.sin(a),0),offsets.reduce((s,a)=>s+Math.cos(a),0));
 const directions=new Map(small.map((n,i)=>{
  const angle=phase+i*step,x=ratio*Math.cos(angle),y=Math.sin(angle),length=Math.hypot(x,y);
  return [n.id,{x:x/length,y:y/length}];
 }));
 for(let pass=0;pass<24;pass++){
  for(const n of out){
   const dir=directions.get(n.id);
   if(dir){
    const larger=out.filter(q=>q.r>n.r*1.8&&q.r>maxR*.2);
    const rim=Math.max(0,...larger.map(q=>(q.x-origin.x)*dir.x+(q.y-origin.y)*dir.y+q.r+n.r+padding));
    n.x+=(origin.x+dir.x*rim-n.x)*.25;
    n.y+=(origin.y+dir.y*rim-n.y)*.25;
   }else{
    const attraction=.006+.025*(n.r/maxR)**2;
    n.x+=(origin.x-n.x)*attraction;
    n.y+=(origin.y-n.y)*attraction;
   }
  }
  out=separateOverlaps(out,padding);
 }
 const shifted=centerOf(out,floor);for(const n of out){n.x+=origin.x-shifted.x;n.y+=origin.y-shifted.y;}return out;
}

export function bubbleLayoutTargets(nodes,aspect){
 let layout=compactTargets(nodes,aspect);
 if(layout.length<3)return layout;
 const padding=layoutGap(layout);
 const boxAspect=({left,right,top,bottom})=>(right-left)/(bottom-top);
 let box=extent(layout);
 for(let pass=0;pass<4;pass++){
  const error=Math.log(aspect/boxAspect(box));
  if(Math.abs(error)<.045)break;
  const spread=Math.exp(Math.max(-.3,Math.min(.3,error*.65)));
  const cx=(box.left+box.right)/2,cy=(box.top+box.bottom)/2;
  // Shape only the overall envelope. The circles keep their heat radii.
  const candidate=separateOverlaps(layout.map(node=>({
   ...node,x:cx+(node.x-cx)*spread,y:cy+(node.y-cy)/spread
  })),padding);
  const candidateBox=extent(candidate);
  if(Math.abs(Math.log(aspect/boxAspect(candidateBox)))>=Math.abs(error))break;
  layout=candidate;
  box=candidateBox;
 }
 return layout;
}

// Exponential convergence with a screen-space speed cap, independent of frame rate.
export function approachLayout(nodes,targets,dt,scale=1,hold=false){
 const map=new Map(targets.map(n=>[n.id,n])),seconds=Math.min(.05,Math.max(0,dt)),k=Math.max(.025,scale);
 return nodes.map(n=>{const t=map.get(n.id);if(!t||hold)return {...n};const dx=t.x-n.x,dy=t.y-n.y,d=Math.hypot(dx,dy);if(d*k<.8)return {...n};
  const fraction=Math.min(1-Math.exp(-seconds/ .65),72*seconds/(d*k));return {...n,x:n.x+dx*fraction,y:n.y+dy*fraction};});
}
export function fitCamera(nodes,w,h){
 if(!nodes.length)return {x:w/2,y:h/2,k:.55};
 const insetX=Math.min(100,w*(w<600?.20:.08)),insetY=Math.min(66,h*(w<600?.13:.09));
 const box=extent(nodes),k=clampZoom(Math.min(
  Math.max(40,w-2*insetX)/Math.max(1,box.right-box.left),
  Math.max(40,h-2*insetY)/Math.max(1,box.bottom-box.top)
 ));
 return {k,x:w/2-(box.right+box.left)*k/2,y:h/2-(box.top+box.bottom)*k/2};
}
const bound=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));

// Clip the segment against a padded box. This also detects a leader wholly inside it.
function hitsCard(a,b,card,pad=3){
 let start=0,end=1;
 for(const [from,to,min,max] of [[a.x,b.x,card.x-pad,card.x+card.width+pad],[a.y,b.y,card.y-pad,card.y+card.height+pad]]){
  const d=to-from;
  if(!d){if(from<min||from>max)return false;continue;}
  const t1=(min-from)/d,t2=(max-from)/d;
  start=Math.max(start,Math.min(t1,t2));end=Math.min(end,Math.max(t1,t2));
  if(start>end)return false;
 }
 return true;
}
function leadersTouch(a,b,c,d){
 const cross=(p,q,r)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
 if(cross(a,b,c)*cross(a,b,d)<0&&cross(c,d,a)*cross(c,d,b)<0)return true;
 return Math.min(segmentDistance(a,c,d),segmentDistance(b,c,d),segmentDistance(c,a,b),segmentDistance(d,a,b))<3;
}
const turns=[0,...Array.from({length:8},(_,i)=>[(i+1)*Math.PI/8,-(i+1)*Math.PI/8]).flat().slice(0,-1)];
// Meet the straight part of a rounded card edge, clear of its corners.
export function cardMeetPoint(n,card){
 const end={x:bound(n.x,card.x+8,card.x+card.width-8),y:bound(n.y,card.y+8,card.y+card.height-8)};
 if(n.x<card.x||n.x>card.x+card.width){
  if(n.y>=card.y&&n.y<=card.y+card.height||Math.min(Math.abs(n.x-card.x),Math.abs(n.x-card.x-card.width))>Math.min(Math.abs(n.y-card.y),Math.abs(n.y-card.y-card.height)))end.x=n.x<card.x?card.x:card.x+card.width;
  else end.y=n.y<card.y?card.y:card.y+card.height;
 }else end.y=n.y<card.y?card.y:card.y+card.height;
 return end;
}
export function bubbleMeetPoint(n,end){
 const vx=end.x-n.x,vy=end.y-n.y,d=Math.hypot(vx,vy);
 return d>0?{x:n.x+vx*n.r/d,y:n.y+vy*n.r/d}:{x:n.x+n.r,y:n.y};
}
const angleDelta=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
// Ease the card's offset from its bubble. The card follows bubble motion
// exactly, but a forced change of side travels instead of teleporting.
export function smoothLabelOffsets(previous,targets,dt,rate=4){
 const next=new Map(),seconds=Math.min(.1,Math.max(0,dt)),fraction=1-Math.exp(-seconds*rate);
 for(const target of targets){
  const old=previous?.get(target.id);
  next.set(target.id,old?{...target,
   offsetX:old.offsetX+(target.offsetX-old.offsetX)*fraction,
   offsetY:old.offsetY+(target.offsetY-old.offsetY)*fraction
  }:target);
 }
 return next;
}

export function leaderLabels(nodes,w,h,previous=new Map()){
 if(!nodes.length||w<100||h<100)return [];
 const labels=[],origin=centerOf(nodes);
 for(const n of [...nodes].sort((a,b)=>b.r-a.r||a.id.localeCompare(b.id))){
  const old=previous.get(n.id);
  if(n.r>=(old?48:42)||n.r<=0||n.x<0||n.x>w||n.y<0||n.y>h)continue;
  const compact=w<600,font=compact?11:12,inset=compact?15:31;
  const title=n.title.split(' · ')[0],width=Math.min(w-20,compact?96:164,Math.max(compact?68:104,title.length*font+inset+7));
  const chars=Math.max(4,Math.floor((width-inset-5)/font)),parts=Array.from(title),lines=[parts.slice(0,chars).join('')];
  if(parts.length>chars)lines.push(parts.slice(chars,chars*2-1).join('')+(parts.length>chars*2-1?'…':''));
  const height=compact?(lines.length>1?33:23):(lines.length>1?48:36),outward=Math.atan2(n.y-origin.y,n.x-origin.x);
  const place=(x,y)=>{
   const card={x:bound(x,10,w-width-10),y:bound(y,10,h-height-10),width,height};
   if(card.y<62&&(card.x<110||card.x+width>w-Math.min(240,w*.61))||card.y+height>h-46&&card.x+width>w-216)return null;
   const end=cardMeetPoint(n,card),vx=end.x-n.x,vy=end.y-n.y,d=Math.hypot(vx,vy),length=d-n.r;
   if(length<6||length>76)return null;
   const realAngle=Math.atan2(vy,vx),start=bubbleMeetPoint(n,end);
   if(nodes.some(c=>Math.hypot(bound(c.x,card.x,card.x+width)-c.x,bound(c.y,card.y,card.y+height)-c.y)<c.r+6||
    (c.id!==n.id&&segmentDistance(c,start,end)<c.r+3)))return null;
   if(labels.some(l=>card.x<l.x+l.width+6&&card.x+width+6>l.x&&card.y<l.y+l.height+6&&card.y+height+6>l.y||
    hitsCard(start,end,l)||hitsCard(l.start,l.end,card)||leadersTouch(start,end,l.start,l.end)))return null;
   return {...card,id:n.id,color:n.color,title,lines,compact,start,end,angle:realAngle,distance:length,
    offsetX:card.x-n.x,offsetY:card.y-n.y,cost:length+25*(1-Math.cos(angleDelta(realAngle,outward)))};
  };
  let best=null,score=Infinity;
  // A label that still fits keeps its offset relative to the bubble. Side
  // changes only happen when this position becomes invalid, not because the
  // bubble drifted a few pixels.
  if(old&&Number.isFinite(old.offsetX)&&Number.isFinite(old.offsetY))best=place(n.x+old.offsetX,n.y+old.offsetY);
  if(!best)for(const distance of [12,22,36,52,72])for(const turn of turns){
   const angle=outward+turn,dx=Math.cos(angle),dy=Math.sin(angle);
   const reach=n.r+distance+Math.min(width/(2*Math.abs(dx)),height/(2*Math.abs(dy)));
   const candidate=place(n.x+dx*reach-width/2,n.y+dy*reach-height/2);
   if(!candidate)continue;
   const cost=candidate.cost+(old?18*(1-Math.cos(angleDelta(candidate.angle,old.angle))):0);
   if(cost<score){candidate.cost=cost;best=candidate;score=cost;}
  }
  if(best)labels.push(best);
 }
 return labels;
}

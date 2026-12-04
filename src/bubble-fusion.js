export const FUSION_CONTACT_MS=850;
const ENTRY_EASE=2.2;
const REFERENCE_DROP_RADIUS=22;
const clamp=value=>Math.max(0,Math.min(1,value));
const smooth=value=>value*value*(3-2*value);

export const FUSION_DESIGNS={
 spread:{angle:-.37,turn:0,duration:810,depth:25,roundness:32,response:12,swallow:1.05,continuous:true}
};

export function fusionFrame(time,design,{host=67,drop=22,gap=68,angle=design.angle,keepHost=false}={}){
 const scale=drop/REFERENCE_DROP_RADIUS,depth=design.depth*scale;
 const elapsed=time-FUSION_CONTACT_MS;
 if(elapsed<0){
  const t=clamp(time/FUSION_CONTACT_MS);
  // Match the incoming velocity to the penetration velocity at contact.
  const slope=design.continuous?depth*ENTRY_EASE*FUSION_CONTACT_MS/(design.duration*gap):0;
  const remaining=1-(smooth(t)+slope*t*t*(t-1));
  return {host,drop,distance:host+drop+gap*remaining,angle:angle-design.turn*.08*remaining,phase:'approach'};
 }
 const progress=clamp(elapsed/design.duration);
 const absorbed=smooth(clamp(progress**design.swallow));
 const moving=drop*(1-absorbed);
 const body=keepHost?host:Math.sqrt(host*host+drop*drop-moving*moving);
 const penetration=depth*(1-(1-progress)**ENTRY_EASE);
 const distance=body+moving-penetration;
 const fillet=(.25+design.roundness*smooth(clamp(penetration/((design.response??18)*scale)))*(1-.7*progress))*scale;
 const phase=distance>=body+moving?'approach':distance+moving<=body||moving<.1?'settled':'merge';
 return {host:body,drop:moving,distance,fillet,angle:angle+design.turn*smooth(progress),phase};
}

const circlePath=(x,r)=>`M${x-r},0a${r},${r} 0 1 0 ${2*r},0a${r},${r} 0 1 0 ${-2*r},0Z`;

export function fusionOutline({host,drop,distance,fillet,phase},includeHost=true){
 if(phase==='approach')return (includeHost?circlePath(0,host):'')+circlePath(distance,drop);
 if(phase==='settled')return includeHost?circlePath(0,host):'';

 // Two concave arcs meet the two overlapping circles tangentially.
 const a=host+fillet,b=drop+fillet;
 const x=(a*a-b*b+distance*distance)/(2*distance);
 const y=Math.sqrt(Math.max(0,a*a-x*x));
 const hx=host*x/a,hy=host*y/a,dx=distance+drop*(x-distance)/b,dy=drop*y/b;
 const hostArc=x>0?1:0,dropArc=x<distance?1:0;
 return `M${hx},${-hy}A${host},${host} 0 ${hostArc} 0 ${hx},${hy}`+
  `A${fillet},${fillet} 0 0 1 ${dx},${dy}A${drop},${drop} 0 ${dropArc} 0 ${dx},${-dy}`+
  `A${fillet},${fillet} 0 0 1 ${hx},${-hy}Z`;
}

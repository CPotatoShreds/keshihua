import React,{useId,useMemo} from 'react';
import {arc,pie} from 'd3';
import {useSize} from './useSize';
import {createTopicWordMeasure,spreadWords} from './detail-geometry';

function activate(onClick){
 return {onClick,onKeyDown:event=>{
  if(event.key!=='Enter'&&event.key!==' ')return;
  event.preventDefault();
  onClick();
 }};
}

export function Cloud({words,tuning,color,onWord,selected,empty}){
 const [ref,{width,height}]=useSize(),measure=useMemo(createTopicWordMeasure,[]);
 const layout=useMemo(()=>spreadWords(words,width,height,measure,tuning),[words,width,height,measure,tuning]);
 return <div className="field-cloud" ref={ref}>
  {layout.length?<svg width={width} height={height} role="group" aria-label={`近 ${tuning.textWindow||60} 分钟词云`}>
   {layout.map(({word,cluster,value,x,y,font,bw,bh},index)=><g key={word} transform={`translate(${x} ${y})`}
    className="field-word" tabIndex="0" role="button" aria-label={word+'，查看词树'} aria-pressed={selected===word}
    {...activate(()=>onWord(word))}>
    <title>{word} · 词权重 {Math.round(value)}</title>
    <rect x={-bw/2} y={-bh/2} width={bw} height={bh} fill="transparent"/>
    <text textAnchor="middle" y={font*.34} fontSize={font} fontWeight={index<5?700:500} fill={color(cluster)}>{word}</text>
   </g>)}
  </svg>:<span role="status">{empty}</span>}
 </div>;
}

const makeSectors=pie().sort(null).value(item=>item.share).startAngle(-.27).endAngle(2*Math.PI-.27);
const ringShape=arc().innerRadius(103).outerRadius(210).cornerRadius(12);

export function CompositionRing({items,title,focused,empty}){
 const id=useId();
 if(empty)return <p className="field-empty" role="status">{empty}</p>;
 const sectors=makeSectors(items.filter(item=>item.share>0));
 const feature=items.find(item=>item.id===focused);
 return <svg className="composition-ring" viewBox="-240 -240 480 480" role="group" aria-label={title}>
  <defs>{sectors.map(({data},index)=><linearGradient key={data.id} id={id+'-'+index} x1="0" x2="1" y1="0" y2="1">
   <stop stopColor={`color-mix(in srgb,${data.color} 89%,white)`}/>
   <stop offset="1" stopColor={data.color}/>
  </linearGradient>)}</defs>
  {sectors.map((sector,index)=>{
   const item=sector.data,span=sector.endAngle-sector.startAngle;
   const padding=Math.min(.041,span*.30);
   const segment={...sector,startAngle:sector.startAngle+padding/2,endAngle:sector.endAngle-padding/2};
   const middle=(sector.startAngle+sector.endAngle)/2;
   const x=Math.sin(middle),y=-Math.cos(middle),path=ringShape(segment);
   return <g key={item.id} className="composition-sector" data-lifted={focused===item.id||undefined}
    style={{'--lift-x':`${x*14}px`,'--lift-y':`${y*14}px`}}>
    <path d={path} fill="transparent" className="composition-hit" role="button" tabIndex="0"
     aria-label={item.title+' '+item.percent+'%'} aria-pressed={item.pinned}
     onPointerEnter={item.onEnter} onPointerLeave={item.onLeave} onFocus={item.onEnter} onBlur={item.onLeave}
     {...activate(item.onSelect)}/>
    <g className="composition-ink" aria-hidden="true">
     <path d={path} fill={`url(#${id}-${index})`}/>
     {span>.43&&<text data-neutral={item.id==='group:neutral'||undefined} x={x*156.5} y={y*156.5} textAnchor="middle" dominantBaseline="central">{item.percent}%</text>}
    </g>
   </g>;
  })}
  {feature?<g className="composition-center" aria-hidden="true">
   <text y="-10" className="composition-number">{feature.percent}<tspan fontSize="19">%</tspan></text>
   <text y="24" fontSize={feature.title.length>10?13:16}>{feature.title}</text>
  </g>:<text className="composition-center" y="0" dominantBaseline="central" aria-hidden="true">{title}</text>}
 </svg>;
}

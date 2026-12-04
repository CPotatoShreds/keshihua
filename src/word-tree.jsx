import {apiFetch} from './api-fetch.js';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Scan} from 'lucide-react';
import {useSize} from './useSize';

const FONT='"PingFang SC","Microsoft YaHei",Arial,sans-serif';
const PADDING=12;

function layoutTree(tree,measure,label,preferredGap,rowGap,width,height,fontSize){
 const countWidth=count=>measure(String(count),9);
 const root={node:tree.left,label:label(tree.root),level:0,x:0,y:0};
 root.width=Math.max(86,measure(root.label,17,600)+4+countWidth(tree?.count)+24);
 const columns=[root.width];
 const sides=[-1,1].map(side=>{
  const nodes=[],children=(side<0?tree.left:tree.right)?.children||[];
  let leaves=0;
  function visit(node,parent,path){
   const level=parent.level+1,entry={node,parent,path,level,label:label(node.token)};
   entry.width=measure(entry.label,fontSize)+4+countWidth(node.count)+6;
   columns[level]=Math.max(columns[level]||0,entry.width);
   nodes.push(entry);
   const kids=node.children.map(child=>visit(child,entry,path+'/'+child.token));
   entry.y=kids.length?(kids[0].y+kids.at(-1).y)/2:leaves++*rowGap;
   return entry;
  }
  children.forEach(child=>visit(child,root,side+'/'+child.token));
  return {side,nodes,leaves};
 });
 const offsets=[0];
 for(let level=1;level<columns.length;level++){
  offsets[level]=offsets[level-1]+Math.max(preferredGap,(columns[level-1]+columns[level])/2+20);
 }
 const outer=offsets.at(-1)+columns.at(-1)/2+PADDING;
 const innerWidth=Math.max(width,Math.ceil(2*outer)),innerHeight=Math.max(height,Math.max(...sides.map(s=>s.leaves),1)*rowGap+38);
 root.x=innerWidth/2;
 root.y=innerHeight/2;
 for(const {side,nodes,leaves} of sides){
  for(const entry of nodes){
   entry.x=root.x+side*offsets[entry.level];
   entry.y+=root.y-(leaves-1)*rowGap/2;
   entry.side=side;
  }
 }
 return {root,nodes:sides.flatMap(s=>s.nodes),innerWidth,innerHeight};
}

export function WordTree({root,color='#547c8e',compact=false,fitWidth=false,tuning,onRootChange,treeBase=null}){
 const [viewport,{width,height}]=useSize();
 const gesture=useRef(null),wheel=useRef(null),suppressClick=useRef(false);
 const [hovered,setHovered]=useState(null),[camera,setCamera]=useState(null);
 const [remote,setRemote]=useState(null);
 const rowGap=compact?tuning.treeCompactRow:tuning.treeRowGap,fontSize=compact?tuning.treeCompactFont:tuning.treeFont;
 const colGap=compact?tuning.treeCompactCol:tuning.treeColMax;
 const {treeChars}=tuning;
 useEffect(()=>{
  if(!treeBase||!root){setRemote(null);return;}
  const controller=new AbortController();
  const separator=treeBase.includes('?')?'&':'?';
  apiFetch(treeBase+separator+'root='+encodeURIComponent(root),{signal:controller.signal})
   .then(response=>response.ok?response.json():null)
   .then(json=>{if(!controller.signal.aborted)setRemote({root,data:json&&json.count!==undefined?json:null,error:!json});})
   .catch(()=>{if(!controller.signal.aborted)setRemote({root,data:null,error:true});});
  return ()=>controller.abort();
 },[treeBase,root]);
 const result=remote?.root===root?remote:null;
 const tree=result?.data;
 const measure=useMemo(()=>{
  const ctx=document.createElement('canvas').getContext('2d');
  return (text,size,weight=400)=>{
   ctx.font=`${weight} ${size}px ${FONT}`;
   return Math.ceil(ctx.measureText(text).width);
  };
 },[]);
 const layout=useMemo(()=>{
  const label=word=>treeChars>0&&word.length>treeChars?word.slice(0,treeChars-1)+'…':word;
  return tree?.count?layoutTree(tree,measure,label,colGap,Math.max(rowGap,fontSize+6),width,height,fontSize):null;
 },[tree,measure,treeChars,colGap,rowGap,width,height,fontSize]);
 const center=layout?.root;
 const fit=layout&&fitWidth&&width&&height?Math.min(1,width/layout.innerWidth,height/layout.innerHeight):1;
 const position=camera?.root===root?camera:{x:0,y:0,zoom:1};
 const scale=fit*position.zoom;
 const updateCamera=change=>setCamera(previous=>({
  root,...change(previous?.root===root?previous:{x:0,y:0,zoom:1})
 }));
 wheel.current=event=>{
  if(!layout)return;
  event.preventDefault();
  const bounds=viewport.current.getBoundingClientRect();
  const x=event.clientX-bounds.left-width/2,y=event.clientY-bounds.top-height/2;
  const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?height:1);
  updateCamera(previous=>{
   const zoom=Math.max(.45,Math.min(5,previous.zoom*Math.exp(-delta*.002)));
   const ratio=zoom/previous.zoom;
   return {zoom,x:x-(x-previous.x)*ratio,y:y-(y-previous.y)*ratio};
  });
 };
 useEffect(()=>{
  const element=viewport.current;
  const onWheel=event=>wheel.current(event);
  element.addEventListener('wheel',onWheel,{passive:false});
  return ()=>element.removeEventListener('wheel',onWheel);
 },[]);
 const startDrag=event=>{
  if(event.button!==0)return;
  suppressClick.current=false;
  gesture.current={id:event.pointerId,x:event.clientX,y:event.clientY,start:position,moved:false};
 };
 const moveDrag=event=>{
  const drag=gesture.current;
  if(!drag||drag.id!==event.pointerId)return;
  const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
  if(!drag.moved){
   if(Math.hypot(dx,dy)<5)return;
   drag.moved=true;
   suppressClick.current=true;
   event.currentTarget.setPointerCapture(event.pointerId);
   event.currentTarget.dataset.dragging='true';
   setHovered(null);
  }
  setCamera({root,x:drag.start.x+dx,y:drag.start.y+dy,zoom:drag.start.zoom});
 };
 const endDrag=event=>{
  if(gesture.current?.id!==event.pointerId)return;
  gesture.current=null;
  delete event.currentTarget.dataset.dragging;
 };
 const active=hovered?.root===root?hovered.path:null;
 const isOn=path=>active&&(active===path||active.startsWith(path+'/'));
 return <div className="word-tree">
  <div className="word-tree-scroll" ref={viewport}>
   {layout?<svg width={width} height={height} role="group" aria-label={`“${root}”的单词树`} fontFamily={FONT}
    onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
    onPointerLeave={event=>{if(!gesture.current?.moved)endDrag(event);}} onLostPointerCapture={endDrag}
    onClickCapture={event=>{if(suppressClick.current){suppressClick.current=false;event.stopPropagation();}}}>
    <g transform={`translate(${width/2+position.x} ${height/2+position.y}) scale(${scale}) translate(${-center.x} ${-center.y})`}>
    {layout.nodes.map(({node,path,x,y,side,width,parent})=>{
     const start=parent.x+side*(parent.width/2+2),end=x-side*(width/2+2),mid=(start+end)/2,on=isOn(path);
     return <path key={path} d={`M${start},${parent.y} C${mid},${parent.y} ${mid},${y} ${end},${y}`} fill="none" stroke={color} strokeOpacity={on ? .95 : .38} strokeWidth={1+4*Math.sqrt(node.count/Math.max(1,tree.count))}/>;
    })}
    <rect x={center.x-center.width/2} y={center.y-21} width={center.width} height="42" rx="21" fill={color}/>
    <text x={center.x} y={center.y} dominantBaseline="central" textAnchor="middle" fontSize="17" fontWeight="600" fill="white">{center.label}<tspan dx="4" fontSize="11" fill="white">{tree?.count}</tspan></text>
    {layout.nodes.map(({node,path,x,y,width,label})=>{
     const highlight=()=>setHovered({root,path}),reset=()=>setHovered(null),select=()=>onRootChange?.(node.token);
     return <g key={path} className="word-tree-node" role="button" tabIndex="0" aria-label={`${node.token}，出现${node.count}次`}
      onPointerEnter={highlight} onPointerLeave={reset} onFocus={highlight} onBlur={reset}
      onClick={select} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();select();}}}>
      <rect x={x-width/2} y={y-fontSize/2-2} width={width} height={fontSize+4} fill="transparent"/>
      <text x={x} y={y} dominantBaseline="central" textAnchor="middle" fontSize={fontSize} fill={isOn(path)?'#214a5d':'#4b6777'}>{label}<tspan dx="4" fontSize="9" fill="#718b9a">{node.count}</tspan></text>
      <title>{node.token} · {node.count}次{node.example?'\n'+node.example:''}</title>
     </g>;
    })}
    </g>
   </svg>:<div className="word-tree-empty">{!result?'正在读取词树…':result.error?'暂时无法读取词树':`「${root}」在当前语料中暂无足够语境`}</div>}
  </div>
  {layout&&<button type="button" className="word-tree-reset" aria-label="复位视图" title="复位视图" onClick={()=>setCamera(null)}><Scan size={15}/></button>}
 </div>;
}

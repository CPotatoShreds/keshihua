export function createTopicWordMeasure(){
 const context=document.createElement('canvas').getContext('2d');
 return (word,size)=>{
  context.font=`600 ${size}px "PingFang SC","Microsoft YaHei",Arial,sans-serif`;
  return context.measureText(word).width;
 };
}

// Search an ellipse in screen coordinates. Glyphs keep their natural proportions.
export function spreadWords(words,width,height,measure,{cloudMax,cloudGap,cloudMinFont,cloudMaxFont}){
 if(width<40||height<40)return [];
 const sorted=[...words].sort((a,b)=>b.value-a.value).slice(0,cloudMax);
 const rx=width/2,ry=height/2,peak=sorted[0]?.value||1;
 const base=Math.min(ry*.48,Math.sqrt(width*height)*.16,cloudMaxFont*3.6);
 const points=[[0,0]];
 for(let ring=1;ring<=48;ring++){
  for(let j=0;j<ring*5;j++){
   const angle=j*2*Math.PI/(ring*5)+ring*2.4;
   points.push([Math.cos(angle)*rx*ring/48,Math.sin(angle)*ry*ring/48]);
  }
 }
 let best=[];
 for(const scale of [1,.89,.79,.69,.6]){
  const placed=[];
  for(const [i,w] of sorted.entries()){
   const weight=Math.sqrt(Math.max(0,w.value)/peak);
   const size=base*scale*(.14+.86*weight/Math.pow(i+1,.32));
   const font=Math.min(Math.max(cloudMinFont,size),width*.72/Math.max(1,measure(w.word,16))*16);
   const bw=measure(w.word,font)+cloudGap*1.7,bh=font+cloudGap;
   const xy=points.find(([x,y])=>((Math.abs(x)+bw/2)/rx)**2+((Math.abs(y)+bh/2)/ry)**2<=1&&
    !placed.some(p=>Math.abs(x-p.x)<(bw+p.bw)/2&&Math.abs(y-p.y)<(bh+p.bh)/2));
   if(xy)placed.push({...w,x:xy[0],y:xy[1],font,bw,bh});
  }
  if(placed.length>best.length)best=placed;
  if(placed.length>=sorted.length*.9)break;
 }
 return best.map(p=>({...p,x:p.x+rx,y:p.y+ry}));
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {radiusFor,layoutGap,separateOverlaps,packTopics,compactTargets,bubbleSceneAspect,bubbleLayoutTargets,approachLayout,leaderLabels,smoothLabelOffsets,zoomAt,fitCamera} from '../src/bubble-world.js';
import {HEAT_DISPLAY_SCALE as K} from '../shared/heat.js';
const bounds=ns=>({w:Math.max(...ns.map(n=>n.x+n.r))-Math.min(...ns.map(n=>n.x-n.r)),h:Math.max(...ns.map(n=>n.y+n.r))-Math.min(...ns.map(n=>n.y-n.r))});
test('circle area preserves heat ratios without minimums or caps',()=>{assert.equal(radiusFor(0),0);assert.ok(Math.abs(radiusFor(1e7)**2/radiusFor(2e6)**2-5)<1e-10);assert.equal(radiusFor(100000*K),100);assert.equal(radiusFor(400000*K),200);assert.ok(radiusFor(1e9)>1000);});
test('camera preserves cursor world position and relative radii',()=>{const c={k:.5,x:120,y:90},p={x:400,y:220},n=zoomAt(c,p,2);assert.equal((p.x-c.x)/c.k,(p.x-n.x)/n.k);assert.equal((p.y-c.y)/c.k,(p.y-n.y)/n.k);const nodes=packTopics([{id:'a',r:1000},{id:'b',r:25},{id:'c',r:100}]);const f=fitCamera(nodes,800,400);assert.ok(f.k<1);assert.equal(nodes.find(q=>q.id==='a').r/nodes.find(q=>q.id==='b').r,40);});
test('current-radius packing is compact, nonoverlapping and follows viewport aspect',()=>{
 const items=Array.from({length:12},(_,i)=>({id:String(i),r:100+i*12}));
 const wide=packTopics(items,2.8),tall=packTopics(items,.65),a=bounds(wide),b=bounds(tall);
 assert.ok(a.w/a.h>b.w/b.h*2);
 for(const nodes of [wide,tall])for(const n of nodes){assert.equal(n.r,items.find(q=>q.id===n.id).r);for(const q of nodes)if(q.id!==n.id)assert.ok(Math.hypot(q.x-n.x,q.y-n.y)>=q.r+n.r+layoutGap(items)-.01);}
 const equal=packTopics(Array.from({length:8},(_,i)=>({id:String(i),r:100})),2),box=bounds(equal);
 assert.ok(equal.length*Math.PI*100**2/(box.w*box.h)>.4);
});
test('the overview uses the measured canvas aspect and takes advantage of wide viewports',()=>{
 const items=[164,143,131,114,113,106,103,83,40,16,9,8].map((r,i)=>({id:String(i),r}));
 assert.equal(bubbleSceneAspect(0,0),1);
 for(const [width,height] of [[1240,464],[2520,1050],[360,450]]){
  const aspect=bubbleSceneAspect(width,height);
  assert.equal(aspect,width/height);
  const layout=bubbleLayoutTargets(packTopics(items,aspect),aspect),box=bounds(layout);
  assert.ok(Math.abs((box.w/box.h)/aspect-1)<.05);
  const camera=fitCamera(layout,width,height);
  assert.ok(box.w*camera.k/width>=(width<600?.59:.79));
  assert.ok(box.w*camera.k<width&&box.h*camera.k<height);
  for(const [i,a] of layout.entries()){
   assert.equal(a.r,items.find(b=>b.id===a.id).r);
   for(const b of layout.slice(i+1))assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>=a.r+b.r-.01);
  }
 }
});
test('local relaxation closes obsolete peak-sized gaps without changing current radii',()=>{
 const large=packTopics(Array.from({length:8},(_,i)=>({id:String(i),r:300})),2);
 let small=large.map(n=>({...n,r:60}));const before=bounds(small);
 for(let i=0;i<8;i++)small=compactTargets(small,2);
 const after=bounds(small);assert.ok(after.w*after.h<before.w*before.h*.35);
 for(const a of small){assert.equal(a.r,60);for(const b of small)if(a.id!==b.id)assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>=a.r+b.r+layoutGap(small)-.01);}
});

test('uniformly changing the heat scale preserves fitted spacing and circle area ratios',()=>{
 const render=multiplier=>{
  const nodes=compactTargets(packTopics([60000,85000,110000,280000,480000].map((heat,i)=>({id:String(i),r:radiusFor(heat*multiplier)})),2),2);
  const camera=fitCamera(nodes,1000,440);
  return nodes.sort((a,b)=>a.id.localeCompare(b.id)).map(node=>[node.x*camera.k+camera.x,node.y*camera.k+camera.y,node.r*camera.k]);
 };
 const small=render(1),large=render(100);
 for(let i=0;i<small.length;i++)for(let j=0;j<3;j++)assert.ok(Math.abs(small[i][j]-large[i][j])<.01);
 assert.ok(Math.abs(large[0][2]**2/large[4][2]**2-.125)<1e-9);
});
test('new topics keep retained coordinates and optional attraction hold preserves centers',()=>{
 const initial=packTopics([{id:'a',r:100},{id:'b',r:80}],2),old=new Map(initial.map(n=>[n.id,n]));
 const next=packTopics([...initial.map(n=>({...n,r:n.r*1.3})),{id:'c',r:50}],2,old);
 for(const n of initial){const p=next.find(q=>q.id===n.id);assert.equal(p.x,n.x);assert.equal(p.y,n.y);}
 const held=approachLayout(next,compactTargets(next,2),.05,.5,true);assert.deepEqual(held,next);
});
test('motion is speed limited and similar across frame rates, without overshoot',()=>{
 const initial=[{id:'a',x:0,y:0,r:50}],target=[{id:'a',x:400,y:150,r:50}];
 const simulate=fps=>{let ns=initial;for(let i=0;i<fps*2;i++){const next=approachLayout(ns,target,1/fps,.5);assert.ok(Math.hypot(next[0].x-ns[0].x,next[0].y-ns[0].y)*.5<=72/fps+1e-8);ns=next;}return ns[0];};
 const a=simulate(30),b=simulate(120);assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<2);assert.ok(a.x>0&&a.x<400);
});
test('nearby bookmarks avoid circles and cards and retain direction during small changes',()=>{
 const nodes=[{id:'large',x:500,y:300,r:130,title:'主体'},{id:'a',x:300,y:170,r:20,title:'城市屋顶菜园'},{id:'b',x:260,y:350,r:15,title:'地铁站无障碍指引'},{id:'c',x:740,y:250,r:25,title:'老电影院重新开门'}];
 const first=leaderLabels(nodes,1000,650);assert.equal(first.length,3);
 const next=leaderLabels(nodes.map(n=>({...n,x:n.x+2})),1000,650,new Map(first.map(l=>[l.id,l])));
 for(const l of first){assert.ok(l.distance<=80);assert.ok(l.end.x===l.x||l.end.x===l.x+l.width||l.end.y===l.y||l.end.y===l.y+l.height);assert.ok(Math.abs(l.angle-next.find(n=>n.id===l.id).angle)<1e-6);assert.equal(l.height,l.lines.length>1?48:36);
  const host=nodes.find(n=>n.id===l.id);assert.ok(Math.abs(Math.hypot(l.start.x-host.x,l.start.y-host.y)-host.r)<1e-8);
  for(const n of nodes){const x=Math.max(l.x,Math.min(l.x+l.width,n.x)),y=Math.max(l.y,Math.min(l.y+l.height,n.y));assert.ok(Math.hypot(x-n.x,y-n.y)>=n.r+6);}
  for(const other of first)if(l.id!==other.id)assert.ok(l.x+l.width<=other.x||other.x+other.width<=l.x||l.y+l.height<=other.y||other.y+other.height<=l.y);
 }
});
test('bookmarks keep their relative offset while the bubble drifts',()=>{
 const q={id:'a',x:500,y:300,r:30,title:'城市屋顶菜园'};
 const first=leaderLabels([q],1000,650)[0];
 assert.ok(first);
 const moved=leaderLabels([{...q,x:q.x+3,y:q.y+4}],1000,650,new Map([[q.id,first]]))[0];
 assert.equal(moved.offsetX,first.offsetX);
 assert.equal(moved.offsetY,first.offsetY);
 assert.equal(moved.angle,first.angle);
});

test('forced label moves ease instead of teleporting',()=>{
 const previous=new Map([['a',{id:'a',offsetX:0,offsetY:0}]]),targets=[{id:'a',offsetX:100,offsetY:-50}];
 const first=smoothLabelOffsets(previous,targets,1/60).get('a');
 assert.ok(first.offsetX>0&&first.offsetX<100);
 assert.ok(first.offsetY<0&&first.offsetY>-50);
 let state=new Map([['a',first]]);
 for(let i=0;i<180;i++)state=smoothLabelOffsets(state,targets,1/60);
 assert.ok(Math.abs(state.get('a').offsetX-100)<1);
 assert.ok(Math.abs(state.get('a').offsetY+50)<1);
});

test('label threshold hysteresis and narrow screen bounds',()=>{
 const q={id:'a',x:190,y:240,r:41,title:'一个很长很长的话题名称'};const first=leaderLabels([q],390,650);assert.equal(first.length,1);
 const memory=new Map(first.map(l=>[l.id,l]));assert.equal(leaderLabels([{...q,r:45}],390,650,memory).length,1);assert.equal(leaderLabels([{...q,r:49}],390,650,memory).length,0);
 for(const l of first){assert.ok(l.x>=10&&l.x+l.width<=380);assert.ok(l.y>=90&&l.y+l.height<=596);}
});

test('an unchanged scene settles instead of orbiting or jittering forever',()=>{
 let nodes=packTopics(Array.from({length:8},(_,i)=>({id:String(i),r:100})),2),targets=nodes,before;
 for(let i=0;i<1800;i++){if(i%11===0)targets=compactTargets(nodes,2);if(i===1680)before=nodes;nodes=approachLayout(nodes,targets,1/60,.5);}
 assert.ok(Math.max(...nodes.map((n,i)=>Math.hypot(n.x-before[i].x,n.y-before[i].y)*.5))<1);
});

const assertSeparated=ns=>{for(let i=0;i<ns.length;i++)for(let j=i+1;j<ns.length;j++)assert.ok(Math.hypot(ns[i].x-ns[j].x,ns[i].y-ns[j].y)>=ns[i].r+ns[j].r-.01);};
test('held time scrubbing corrects growing radii on every frame without changing the data',()=>{
 let nodes=packTopics(Array.from({length:12},(_,i)=>({id:String(i),r:40+i*15})),2);
 for(let frame=0;frame<120;frame++){
  const radii=nodes.map((n,i)=>20+Math.abs(Math.sin(frame*.15+i))*250);
  nodes=nodes.map((n,i)=>({...n,r:radii[i]}));
  nodes=separateOverlaps(approachLayout(nodes,compactTargets(nodes,2),1/60*.35,.5),8);
  assertSeparated(nodes);assert.deepEqual(nodes.map(n=>n.r),radii);
 }
});
test('coincident centers and a sudden large time jump cannot leave circles overlapping',()=>{
 const nodes=Array.from({length:20},(_,i)=>({id:String(i),x:0,y:0,r:20+i*15}));
 const next=separateOverlaps(nodes,4);assertSeparated(next);assert.ok(next.every(n=>Number.isFinite(n.x)&&Number.isFinite(n.y)));
});
test('small circles escape the cavity between large circles and settle outside the core',()=>{
 let nodes=[{id:'a',r:200,x:-210,y:0},{id:'b',r:200,x:210,y:0},{id:'c',r:180,x:0,y:340},{id:'small',r:25,x:0,y:130}];
 let targets=nodes;
 for(let i=0;i<3600;i++){if(i%11===0)targets=compactTargets(nodes,1.8);nodes=separateOverlaps(approachLayout(nodes,targets,1/60,.5),8);assertSeparated(nodes);}
 const core=nodes.filter(n=>n.id!=='small'),small=nodes.find(n=>n.id==='small');
 const cx=core.reduce((s,n)=>s+n.x,0)/3,cy=core.reduce((s,n)=>s+n.y,0)/3,d=Math.hypot(small.x-cx,small.y-cy),ux=(small.x-cx)/d,uy=(small.y-cy)/d;
 assert.ok(d>Math.max(...core.map(n=>Math.hypot(n.x-cx,n.y-cy)))+100);
 assert.ok(core.every(n=>(small.x-n.x)*ux+(small.y-n.y)*uy>n.r+small.r));assertSeparated(nodes);
});

test('small circles occupy the upper and lower perimeter on a wide canvas',()=>{
 const nodes=compactTargets(packTopics([210,68,44,38,30,24,19,16,12,8].map((r,i)=>({id:String(i),r})),2),2);
 const core=nodes.find(n=>n.id==='0');
 assert.ok(nodes.some(n=>n.y+n.r<core.y-core.r*.8));
 assert.ok(nodes.some(n=>n.y-n.r>core.y+core.r*.8));
 const box=bounds(nodes);assert.ok(box.w/box.h<2.25);
});
test('straight callouts cannot cross other leaders, cards or bubbles in dense scenes',()=>{
 const ns=Array.from({length:14},(_,i)=>({id:String(i),title:'社区夜间公共交通',r:12+i%4*3,
  x:400+Math.cos(i*.449)*175,y:248+Math.sin(i*.449)*112}));
 for(const width of [650,820]){
  const labels=leaderLabels(ns,width,500);assert.ok(labels.length>=8);
  const turn=(a,b,c)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  for(const label of labels){
   const {start,end}=label;
   for(const other of labels)if(other.id!==label.id){
    assert.ok(turn(start,end,other.start)*turn(start,end,other.end)>=0||turn(other.start,other.end,start)*turn(other.start,other.end,end)>=0);
    for(let j=0;j<=30;j++){
     const x=start.x+(end.x-start.x)*j/30,y=start.y+(end.y-start.y)*j/30;
     assert.ok(x<other.x||x>other.x+other.width||y<other.y||y>other.y+other.height);
     for(const n of ns)if(n.id!==label.id)assert.ok(Math.hypot(n.x-x,n.y-y)>n.r);
    }
   }
  }
 }
});

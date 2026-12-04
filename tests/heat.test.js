import test from 'node:test';
import assert from 'node:assert/strict';
import {MINUTE,HEAT_DISPLAY_SCALE,recordHeat,decayHeat} from '../shared/heat.js';
import {bubbleHeatValues,hasHeatCoverage,sampleOverviewHeat,sampleTopicHeatSeries} from '../src/scrub-heat.js';
import {createOverviewPreview} from '../server/v1/overview-preview.js';
import {projectHeatSamples} from '../server/v1/model.js';
import {compositionShares,approachShares} from '../src/chart-motion.js';
import {approachBubbleRadius,bubbleFlightX,bubbleVisibleFraction,liveBubbleEntrants,overviewBubbleTopics} from '../src/overview-bubbles.js';

test('record heat uses the same weights and half-life as event projection',()=>{
 assert.equal(recordHeat({layer:'post',metrics:{views:100,likes:4,reposts:2}}),25*HEAT_DISPLAY_SCALE);
 assert.equal(recordHeat({layer:'comment',metrics:{likes:6}}),9*HEAT_DISPLAY_SCALE);
 assert.equal(decayHeat(80,30*MINUTE),40);
});

test('historical composition blends disappearing emotions and never crosses a coverage gap',()=>{
 const emotions=[{e0:100},{e7:100}];
 const first={times:[0,1000],heat:[[100,0],[0,100]],counts:[[10,0],[0,10]],emotions};
 const second={...first,times:[3000,4000]};
 const series={segments:[first,second]};
 assert.deepEqual(sampleTopicHeatSeries(series,250),{values:[75,25],counts:[7.5,2.5],emotions:{e0:75,e7:25}});
 assert.equal(sampleTopicHeatSeries(series,2000),null);
 assert.deepEqual(sampleTopicHeatSeries(series,3750),{values:[25,75],counts:[2.5,7.5],emotions:{e0:25,e7:75}});
});

test('overview heat stays hidden in gaps and beyond the confirmed edge',()=>{
 const state={through:4000,coverage:{segments:[{from:0,to:1000},{from:3000,to:null}]}};
 assert.equal(hasHeatCoverage(state,1000),true);
 assert.equal(hasHeatCoverage(state,2000),false);
 assert.equal(hasHeatCoverage(state,4000),true);
 assert.equal(hasHeatCoverage(state,4001),false);
});

test('composition geometry approaches the exact shares without overshoot or crossing a gap',()=>{
 const a=compositionShares([48,52,0]),b=compositionShares([52,47,1]);
 const next=approachShares(a,b,16);
 assert.ok(next[0]>a[0]&&next[0]<b[0]);
 assert.ok(Math.abs(next.reduce((sum,value)=>sum+value,0)-1)<1e-12);
 const end=Array.from({length:40}).reduce(state=>approachShares(state,b,16),next);
 assert.equal(end,b);
 assert.deepEqual(approachShares(end,compositionShares([0,0,0]),16),[]);
});

test('an admitted topic is visible before its rank entry and after dropping below tenth',()=>{
 const topics=Array.from({length:12},(_,i)=>({id:'topic-'+i,bornAt:100}));
 const admissions=topics.slice(0,11).map(({id})=>({id,at:id==='topic-10'?500:200}));
 const values=Object.fromEntries(topics.map(({id},i)=>[id,{heat:i<10?100_000:i===10?8_000:200_000}]));
 assert.deepEqual(overviewBubbleTopics(topics,values,99,admissions),[]);
 assert.equal(overviewBubbleTopics(topics,values,300,admissions).length,11);
 assert.equal(overviewBubbleTopics(topics,values,800,admissions).at(-1).id,'topic-10');
 assert.deepEqual(overviewBubbleTopics(topics,{},800,admissions),[]);
});

test('the retirement band shrinks continuously to zero and preserves the rise before admission',()=>{
 assert.equal(bubbleVisibleFraction(1,0,1000),1);
 assert.equal(bubbleVisibleFraction(0,0,1000),0);
 const settled=30*MINUTE+1000;
 assert.equal(bubbleVisibleFraction(12_000,settled,1000),1);
 assert.equal(bubbleVisibleFraction(7_500,settled,1000),.5);
 assert.equal(bubbleVisibleFraction(3_000,settled,1000),0);
 const topics=[{id:'a',bornAt:0}],admissions=[{id:'a',at:1000}];
 assert.deepEqual(overviewBubbleTopics(topics,{a:{heat:3_000}},settled,admissions),[]);
 const faded=approachBubbleRadius(22,0,.016,1);
 assert.ok(faded>0&&faded<22);
 assert.equal(approachBubbleRadius(faded,0,1,1),0);
});

test('live entrants use both screen edges and the loaded baseline never flies in',()=>{
 const before=[{id:'a',at:0}],after=[...before,{id:'b',at:1000}];
 assert.deepEqual(liveBubbleEntrants(null,after),[]);
 assert.deepEqual(liveBubbleEntrants(before,after),['b']);
 assert.deepEqual(liveBubbleEntrants(after,after),[]);
 assert.equal(bubbleFlightX(500,30,1000,0,'left'),-38);
 assert.equal(bubbleFlightX(500,30,1000,0,'right'),1038);
 const middle=bubbleFlightX(500,30,1000,.5,'left');
 assert.ok(middle>0&&middle<500);
 assert.equal(bubbleFlightX(500,30,1000,1,'right'),500);
});

test('live and exact history use the topic total when rounded buckets add to a different value',()=>{
 assert.deepEqual(bubbleHeatValues({topicHeat:{a:302},values:{a:[100,100,100],b:[2,5]}}),{a:{heat:302},b:{heat:7}});
});

test('overview preview extends from the previous confirmed edge and rebuilds after a correction',async()=>{
 const state={sourceId:'demo',streamId:'run',revision:0,confirmedThrough:90000,
  coverage:{segments:[{segmentId:'first',from:0,to:60000},{segmentId:'next',from:80000,to:null}]}};
 const anchors={first:[{time:0,heat:100}],next:[{time:80000,heat:200},{time:100000,heat:400}]};
 const reads=[];
 const preview=createOverviewPreview({status:()=>state,topics:()=>[{topicId:'topic'}],log:()=>{},
  store:{async readPreview({segmentId,times,after,heat}){
   reads.push({segmentId,after});
   return projectHeatSamples(anchors[segmentId].filter(row=>after===null||row.time>after),times,heat,after);
  }}
 });
 const range={from:0,to:180000,points:12};
 const initial=await preview.read(range);
 assert.deepEqual(sampleOverviewHeat(initial,0),{topic:{heat:100}});
 assert.equal(sampleOverviewHeat(initial,70000),null);
 assert.equal(sampleOverviewHeat(initial,100000),null);
 state.confirmedThrough=150000;
 const added=await preview.read(range);
 assert.deepEqual(added.segments.map(part=>part.times),[[0,60000],[80000,120000,150000]]);
 assert.deepEqual(reads.at(-1),{segmentId:'next',after:90000});
 assert.ok(sampleOverviewHeat(added,130000).topic.heat>500);
 assert.equal(sampleOverviewHeat(added,70000),null);
 state.revision=1;
 anchors.first[0].heat=150;
 const corrected=await preview.read(range);
 assert.deepEqual(sampleOverviewHeat(corrected,0),{topic:{heat:150}});
 assert.deepEqual(reads.slice(-2),[{segmentId:'first',after:null},{segmentId:'next',after:null}]);
});

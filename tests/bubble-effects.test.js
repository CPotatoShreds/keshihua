import test from 'node:test';
import assert from 'node:assert/strict';
import {bubbleFusionApproach,risingBubbleIds} from '../src/bubble-effects.js';
import {FUSION_CONTACT_MS,FUSION_DESIGNS,fusionFrame,fusionOutline} from '../src/bubble-fusion.js';
import {segmentDistance} from '../src/bubble-geometry.js';

test('visible existing bubbles may fuse on a meaningful gain',()=>{
 const before={steady:20_000,fading:50_000,smallChange:20_000,smallShare:1_000_000,rising:100_000};
 const after={steady:20_000,fading:40_000,smallChange:22_999,smallShare:1_006_000,rising:104_000,entrant:120_000};
 assert.deepEqual(risingBubbleIds(before,after),['rising']);
 assert.deepEqual(risingBubbleIds({},after),[]);
});
test('at most three existing bubbles fuse in a batch, ordered by gain',()=>{
 const before={a:20_000,b:20_000,c:20_000,d:20_000,e:20_000};
 const after={a:25_000,b:27_000,c:25_000,d:30_000,e:23_000};
 assert.deepEqual(risingBubbleIds(before,after),['d','b','a']);
});

test('the spread stays separate until contact, continues at the same speed and settles inside the host',()=>{
 const spread=FUSION_DESIGNS.spread,contact=FUSION_CONTACT_MS,dt=.01;
 const options={host:60,drop:18,gap:24,keepHost:true};
 const before=fusionFrame(contact-dt,spread,options),after=fusionFrame(contact+dt,spread,options);
 const separation=before.distance-before.host-before.drop,overlap=after.host+after.drop-after.distance;
 assert.ok(separation>0&&overlap>0&&Math.abs(separation-overlap)<dt*.00001);
 assert.equal((fusionOutline(before).match(/M/g)??[]).length,2);
 assert.equal((fusionOutline(after).match(/A/g)??[]).length,4);
 const final=fusionFrame(contact+spread.duration,spread,options);
 assert.equal(final.host,options.host);
 assert.equal(final.phase,'settled');
 assert.equal(fusionOutline(final,false),'');
});

test('a fusion approach stays on the canvas and avoids a neighboring bubble',()=>{
 const target={id:'target',x:250,y:150,r:45},neighbor={id:'neighbor',x:330,y:150,r:25};
 const route=bubbleFusionApproach(target,[target,neighbor],440,300);
 assert.ok(route);
 const point=distance=>({x:target.x+Math.cos(route.angle)*distance,y:target.y+Math.sin(route.angle)*distance});
 const end=point(target.r+route.drop),start=point(target.r+route.drop+route.gap);
 assert.ok(segmentDistance(neighbor,start,end)>=neighbor.r+route.drop);
 for(const p of [start,end])assert.ok(p.x>=route.drop&&p.x<=440-route.drop&&p.y>=route.drop&&p.y<=300-route.drop);
 assert.equal(bubbleFusionApproach({...target,r:12},[],440,300),null);
});

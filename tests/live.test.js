import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeFeed,stepPlayer,loopReplayTime,clampViewport,matching} from '../src/live.js';

test('frame merges discard repeated frames and preserve the latest point and source',()=>{
 const source={kind:'demo'};
 const first={seq:5000,time:5000,values:{}};
 const second={seq:10000,time:10000,values:{}};
 const init=mergeFeed(null,{frames:[first],source},true);
 const message={frames:[second]};
 const applied=mergeFeed(init,message);
 const repeated=mergeFeed(applied,{frames:[second,first]});
 assert.deepEqual(repeated.frames,[first,second]);
 assert.deepEqual(repeated.source,source);
});

test('a selected moment stays fixed while live mode follows the edge and retention boundary',()=>{
 const p={time:100000,mode:'manual'};assert.equal(stepPlayer(p,200000,0).time,100000);assert.equal(stepPlayer(p,200000,120000).time,120000);assert.deepEqual(stepPlayer({time:100000,mode:'live'},200000,0),{time:200000,mode:'live'});
});
test('viewport stays separate from the selected moment and clamps at available history',()=>{assert.equal(clampViewport(400,100,0,1000),400);assert.equal(clampViewport(400,100,0,1100),400);assert.equal(clampViewport(20,100,0,1000),100);assert.equal(clampViewport(1100,100,0,1000),1000);});
test('search combines words from topic metadata',()=>{
 const topic={title:'社区音乐节',description:'主办方回应',tags:['补偿']};
 assert.equal(matching(topic,'音乐节 补偿'),true);
 assert.equal(matching(topic,'不存在'),false);
});

test('seven-day replay advances one day every fifteen minutes and wraps without drift',()=>{
 const day=86_400_000,start=1795910400000,end=start+7*day;
 assert.equal(loopReplayTime(start,15*60_000,start,end),start+day);
 assert.equal(loopReplayTime(start,105*60_000,start,end),start);
 assert.equal(loopReplayTime(end-48,1,start,end),start+48);
 assert.equal(loopReplayTime(start,15*60_000,start,end,48),start+day/2);
});

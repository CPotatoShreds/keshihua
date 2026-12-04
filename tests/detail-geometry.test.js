import test from 'node:test';
import assert from 'node:assert/strict';
import {spreadWords} from '../src/detail-geometry.js';

test('cloud keeps the leading word and separates measured labels on both screen sizes',()=>{
 const words=Array.from({length:28},(_,i)=>({word:'话题'+i,value:30-i}));
 for(const [w,h] of [[300,220],[860,450]]){
  const placed=spreadWords(words,w,h,(s,f)=>s.length*f,{cloudMax:28,cloudGap:6,cloudMinFont:11,cloudMaxFont:32});
  assert.equal(placed[0].word,words[0].word);
  assert.ok(placed.length>=12);
  for(const a of placed){
   assert.ok(a.x>=a.bw/2&&a.y>=a.bh/2&&a.x+a.bw/2<=w&&a.y+a.bh/2<=h);
   for(const b of placed)if(a!==b)assert.ok(Math.abs(a.x-b.x)>=(a.bw+b.bw)/2-1e-8||Math.abs(a.y-b.y)>=(a.bh+b.bh)/2-1e-8);
  }
 }
});

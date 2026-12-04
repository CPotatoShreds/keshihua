// Build a deterministic v1 demo archive.
// npm run corpus:build:v1 -- --seed v1 --start 1795910400000 --days 1 --total 20000 --out corpus/out/v1-test

import path from 'node:path';
import {buildV1Corpus} from './generate.js';

const arg=(name,fallback)=>{
 const index=process.argv.indexOf('--'+name);
 return index>=0&&process.argv[index+1]?process.argv[index+1]:fallback;
};

const started=Date.now();
const manifest=buildV1Corpus({
 out:path.resolve(arg('out',path.join('corpus','out','v1-test'))),
 seed:arg('seed','v1'),
 start:Number(arg('start',Date.now())),
 days:Number(arg('days',1)),
 total:Number(arg('total',20000)),
 topicCount:Number(arg('topics',4)),
 onProgress:progress=>{
  if(progress.phase==='topics'&&(progress.done%10===0||progress.done===progress.total))console.log('[v1-corpus] topics '+progress.done+'/'+progress.total);
  if(progress.phase==='merge'&&progress.done%5000000===0)console.log('[v1-corpus] merged '+progress.done+' events');
 }
});
console.log('[v1-corpus] topics='+manifest.topics.length+' records='+manifest.stats.records+' events='+manifest.stats.events);
console.log('[v1-corpus] window '+new Date(manifest.windowStart).toISOString()+' .. '+new Date(manifest.windowEnd).toISOString());
console.log('[v1-corpus] events '+manifest.eventFile+' ('+manifest.eventBytes+' bytes)');
console.log('[v1-corpus] built in '+((Date.now()-started)/1000).toFixed(2)+'s at '+manifest.builtAt);

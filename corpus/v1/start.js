// Start the local v1 demo platform (HTTP + SSE + control).
// npm run corpus:serve:v1

import path from 'node:path';
import {createDemoSource} from './serve.js';

const arg=(name,fallback)=>{
 const index=process.argv.indexOf('--'+name);
 return index>=0&&process.argv[index+1]?process.argv[index+1]:fallback;
};

const startAt=arg('start-at',null);
const source=createDemoSource({
 dir:path.resolve(arg('dir',path.join('corpus','out','v1-7d-delivery'))),
 port:Number(arg('port',process.env.V1_DEMO_PORT??5400)),
 host:arg('host','127.0.0.1'),
 token:arg('token',process.env.V1_DEMO_TOKEN??'demo'),
 initialRatio:Number(arg('ratio',.9)),
 startAt:startAt===null?null:(/^\d+$/.test(startAt)?Number(startAt):Date.parse(startAt)),
 speed:Number(arg('speed',1)),
 log:console.log
});
await source.listen();
console.log('[v1-demo] control POST /control  (paused/speed/duplicate/expire/seekIndex/seekMs/retract/correct)');

let stopping=false;
const shutdown=async()=>{
 if(stopping)return;
 stopping=true;
 await source.close();
 process.exit(0);
};
process.on('SIGINT',shutdown);
process.on('SIGTERM',shutdown);

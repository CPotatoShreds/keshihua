#!/usr/bin/env node
// v1 load and cold-replay evidence.
// Watches /api/corpus/status for a fixed duration and optionally replays a
// source from its earliest cursor to the snapshot cursor to measure cold
// backfill throughput. Default is 30 minutes; use --seconds for a smoke run.

const argv=process.argv.slice(2);
const flag=name=>argv.includes('--'+name);
const value=(name,fallback)=>{
 const index=argv.indexOf('--'+name);
 return index>=0&&argv[index+1]&&!argv[index+1].startsWith('--')?argv[index+1]:fallback;
};
const number=(name,fallback)=>{
 const raw=value(name);
 if(raw===undefined)return fallback;
 const parsed=Number(raw);
 return Number.isFinite(parsed)?parsed:fallback;
};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

const base=value('url',process.env.GUANCHAO_URL??'http://127.0.0.1:5300').replace(/\/+$/,'');
const token=value('token',process.env.GUANCHAO_TOKEN);
const sourceBase=value('source-url',process.env.GUANCHAO_SOURCE_URL);
const sourceToken=value('source-token',process.env.GUANCHAO_SOURCE_TOKEN);
const minutes=number('minutes',30);
const seconds=number('seconds',minutes*60);
const durationMs=Math.max(1000,seconds*1000);
const headers=token?{Authorization:'Bearer '+token}:{};
const sourceHeaders=sourceToken?{Authorization:'Bearer '+sourceToken}:{};

async function status(){
 const response=await fetch(base+'/api/corpus/status');
 if(!response.ok)throw new Error('status '+response.status);
 return response.json();
}

async function replaySource(){
 if(!sourceBase)return null;
 const snapshotResponse=await fetch(sourceBase+'/v1/snapshot',{headers:sourceHeaders});
 if(!snapshotResponse.ok)throw new Error('source snapshot '+snapshotResponse.status);
 const snapshot=await snapshotResponse.json();
 let after=snapshot.recovery.earliestAfter;
 const until=snapshot.cursor;
 const started=Date.now();
 let events=0,bytes=0,pages=0;
 while(pages<200000&&after!==until){
  const response=await fetch(sourceBase+'/v1/replay?after='+encodeURIComponent(after)+'&until='+encodeURIComponent(until)+'&limit=1000',{headers:sourceHeaders});
  if(!response.ok)throw new Error('replay '+response.status);
  const text=await response.text();
  const page=JSON.parse(text);
  events+=page.events.length;
  bytes+=Buffer.byteLength(text);
  pages++;
  after=page.nextCursor;
  if(page.done)break;
 }
 const elapsed=Math.max(1,Date.now()-started);
 return {events,bytes,pages,elapsedMs:elapsed,eventsPerSecond:Math.round(events/elapsed*1000),mibPerSecond:Math.round(bytes/elapsed*1000/1024/1024*100)/100};
}

const samples=[];
const started=Date.now();
while(Date.now()-started<durationMs){
 try{
  const sample=await status();
  samples.push({at:Date.now()-started,mode:sample.mode,events:sample.events,confirmedThrough:sample.confirmedThrough,bytes:sample.storage?.bytes??null,degraded:Boolean(sample.degraded||sample.storage?.degraded)});
 }catch(error){
  samples.push({at:Date.now()-started,error:String(error?.message??error)});
 }
 await sleep(1000);
}
const usable=samples.filter(sample=>!sample.error);
const first=usable[0]??null;
const last=usable[usable.length-1]??null;
const summary={
 url:base,
 durationMs:Date.now()-started,
 samples:samples.length,
 errors:samples.filter(sample=>sample.error).length,
 firstMode:first?.mode??null,
 lastMode:last?.mode??null,
 eventsIngested:first&&last?(last.events??0)-(first.events??0):null,
 confirmedThrough:last?.confirmedThrough??null,
 storageBytesPeak:usable.reduce((peak,sample)=>Math.max(peak,sample.bytes??0),0),
 degraded:usable.some(sample=>sample.degraded),
 coldReplay:await replaySource().catch(error=>({error:String(error?.message??error)}))
};
if(flag('json'))console.log(JSON.stringify(summary,null,2));
else{
 console.log('v1 load  '+base+'  '+(summary.durationMs/1000).toFixed(1)+'s');
 console.log('mode '+summary.firstMode+' -> '+summary.lastMode+'  samples='+summary.samples+'  errors='+summary.errors);
 console.log('ingested events='+summary.eventsIngested+'  confirmedThrough='+summary.confirmedThrough+'  storagePeak='+summary.storageBytesPeak+' bytes  degraded='+summary.degraded);
 if(summary.coldReplay){
  const replay=summary.coldReplay;
  if(replay.error)console.log('cold replay: '+replay.error);
  else console.log('cold replay: '+replay.events+' events / '+replay.pages+' pages / '+(replay.elapsedMs/1000).toFixed(2)+'s = '+replay.eventsPerSecond+' events/s, '+replay.mibPerSecond+' MiB/s');
 }
}
const failed=summary.degraded||summary.errors>0||summary.lastMode!=='live'||Boolean(summary.coldReplay?.error);
process.exitCode=failed?1:0;

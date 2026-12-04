import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'guanchao-v1-integration-'));
const ARCHIVE=path.join(ROOT,'archive');
const STATE=path.join(ROOT,'state');
const TOKEN='demo';

test.after(()=>fs.rmSync(ROOT,{recursive:true,force:true,maxRetries:10,retryDelay:200}));

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function run(args,{env={}}={}){
 const child=spawn(process.execPath,args,{env:{...process.env,...env},stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';
 child.stdout.setEncoding('utf8');
 child.stderr.setEncoding('utf8');
 child.stdout.on('data',chunk=>{stdout+=chunk;});
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 const exit=once(child,'exit').then(([code])=>code);
 return {child,exit,output:()=>stdout,errors:()=>stderr};
}

async function waitForPattern(proc,pattern,{ms=30000,label='pattern'}={}){
 const started=Date.now();
 while(Date.now()-started<ms){
  const match=pattern.exec(proc.output());
  if(match)return match;
  await sleep(50);
 }
 throw new Error('timed out waiting for '+label+'\nstdout: '+proc.output().slice(-1200)+'\nstderr: '+proc.errors().slice(-1200));
}

async function stop(proc){
 if(!proc||proc.child.exitCode!==null)return;
 proc.child.kill();
 const timer=setTimeout(()=>{try{proc.child.kill('SIGKILL');}catch{}},3000);
 try{await proc.exit;}finally{clearTimeout(timer);}
}

async function getJson(base,route){
 const response=await fetch(base+route);
 return {status:response.status,body:await response.json()};
}

test('the demo platform, the contract suite and the v1 Node entry run end to end',{timeout:120000},async t=>{
 const build=run(['corpus/v1/build.js','--seed','integration','--start','1795910400000','--days','1','--total','300','--topics','2','--out',ARCHIVE]);
 assert.equal(await build.exit,0,build.errors());
 const source=run(['corpus/v1/start.js','--dir',ARCHIVE,'--port','0','--token',TOKEN]);
 t.after(()=>stop(source));
 const sourceMatch=await waitForPattern(source,/(http:\/\/127\.0\.0\.1:\d+)/,{label:'demo platform listening'});
 const sourceBase=sourceMatch[1];
 const contract=run(['scripts/v1-contract.mjs','--url',sourceBase,'--token',TOKEN,'--pages','2','--page-size','50','--live','900','--json']);
 const contractCode=await contract.exit;
 assert.equal(contractCode,0,contract.errors()+contract.output().slice(-2000));
 const report=JSON.parse(contract.output());
 assert.equal(report.ok,true);
 assert.ok(report.checks.length>=20);
 assert.ok(report.checks.some(check=>check.id==='source:snapshot'&&check.ok));
 assert.ok(report.checks.some(check=>check.id==='source:replay'&&check.ok));
 assert.ok(report.checks.some(check=>check.id==='source:sse'&&check.ok));
 const app=run(['server/v1/main.js'],{env:{
  GUANCHAO_SOURCE_KIND:'demo',
  GUANCHAO_SOURCE_URL:sourceBase,
  GUANCHAO_SOURCE_TOKEN:TOKEN,
  GUANCHAO_STATE_DIR:STATE,
  GUANCHAO_HOST:'127.0.0.1',
  GUANCHAO_PORT:'0',
  GUANCHAO_DATA_BUDGET_BYTES:String(512*1024*1024)
 }});
 t.after(()=>stop(app));
 const appMatch=await waitForPattern(app,/listening http:\/\/127\.0\.0\.1:(\d+)/,{label:'v1 node entry listening'});
 const base='http://127.0.0.1:'+appMatch[1];
 let health;
 for(let attempt=0;attempt<200;attempt++){
  try{const result=await getJson(base,'/health');if(result.body.mode==='live'){health=result.body;break;}}catch{}
  await sleep(100);
 }
 assert.ok(health,'the v1 entry should reach live mode');
 assert.equal(health.mode,'live');
 const snapshot=await getJson(base,'/api/snapshot');
 assert.equal(snapshot.status,200);
 assert.equal(snapshot.body.source.kind,'demo');
 assert.equal(snapshot.body.model,'platform-v1');
 assert.ok(snapshot.body.topics.length>=2);
 assert.equal(snapshot.body.frames.length,1);
 assert.ok(snapshot.body.retentionStart<snapshot.body.frames[0].time);
 assert.ok(snapshot.body.confirmedThrough!==null);
 const history=await getJson(base,'/api/heat/history?at='+snapshot.body.confirmedThrough);
 assert.equal(history.status,200);
 assert.equal(history.body.available,true);
 assert.ok(Object.keys(history.body.values).length>=1);
 const status=await getJson(base,'/api/corpus/status');
 assert.equal(status.status,200);
 assert.equal(status.body.mode,'live');
 assert.ok(status.body.storage.bytes>0);
 assert.ok(status.body.confirmedThrough!==null);
 await stop(app);
 await stop(source);
});

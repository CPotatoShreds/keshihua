#!/usr/bin/env node
// V1-01 adapter contract entry.
// Default: run the frozen fixtures (offline, deterministic).
// With --url (or GUANCHAO_CONTRACT_URL): also run read-only checks against a
// platform adapter or the demo source: snapshot, bounded replay, SSE, discussion
// and error codes. Fault controls are demo-only and stay with V1-04.

import {runContractChecks} from '../shared/v1/contract-suite.js';

const argv=process.argv.slice(2);
const flag=name=>argv.includes('--'+name);
const value=name=>{
 const index=argv.indexOf('--'+name);
 const next=argv[index+1];
 return index>=0&&next&&!next.startsWith('--')?next:undefined;
};
const number=name=>{
 const raw=value(name);
 if(raw===undefined)return undefined;
 const parsed=Number(raw);
 return Number.isFinite(parsed)?parsed:undefined;
};

const baseUrl=value('url')??process.env.GUANCHAO_CONTRACT_URL;
const token=value('token')??process.env.GUANCHAO_CONTRACT_TOKEN;
const runFixtures=!flag('source-only');
const runSource=Boolean(baseUrl)&&!flag('fixtures-only');
const mode=[runFixtures?'fixtures':null,runSource?'source':null].filter(Boolean).join('+')||'none';

if(flag('help')){
 console.log(`usage: node scripts/v1-contract.mjs [options]

  --url <base>        run read-only checks against a source (env GUANCHAO_CONTRACT_URL)
  --token <token>     bearer token for the source (env GUANCHAO_CONTRACT_TOKEN)
  --pages <n>         replay pages to walk (default 1)
  --page-size <n>     events per replay page (default 1)
  --live <ms>         SSE observation window (default 5000)
  --timeout <ms>      per-request timeout (default 10000)
  --no-auth-check     skip the unauthenticated 401 check
  --fixtures-only     skip source checks even when a URL is set
  --source-only       skip the offline fixture checks
  --live-only         validate a platform that does not provide replay
  --json              machine-readable output
`);
 process.exit(0);
}

const options={
 fixtures:runFixtures,
 baseUrl:runSource?baseUrl:undefined,
 token,
 pages:number('pages'),
 pageSize:number('page-size'),
 liveMs:number('live'),
 timeoutMs:number('timeout'),
 checkAuth:!flag('no-auth-check'),
 requireReplay:!flag('live-only')
};

try{
 const result=await runContractChecks(options);
 if(flag('json')){
  console.log(JSON.stringify({mode,baseUrl:runSource?baseUrl:null,...result},null,2));
 }else{
  console.log('guanchao v1 contract  mode='+mode+(runSource?'  source='+baseUrl:''));
  for(const check of result.checks){
   const detail=check.ok&&check.detail?JSON.stringify(check.detail):'';
   console.log((check.ok?'[ok]   ':'[fail] ')+check.id+(detail?' '+detail:''));
   if(!check.ok)console.log('       '+check.error);
  }
  const passed=result.checks.filter(check=>check.ok).length;
  console.log('\n'+passed+'/'+result.checks.length+' checks passed');
 }
 process.exitCode=result.ok?0:1;
}catch(error){
 console.error('[fatal] '+String(error?.stack||error));
 process.exitCode=1;
}

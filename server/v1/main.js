// npm run start:v1
// Serves dist/client, the public HTTP API and SSE from one Node process while
// ingesting the configured platform source into the local state directory.

import {createV1App,loadConfig} from './app.js';

const config=loadConfig();
let app;
try{
 app=await createV1App(config);
}catch(error){
 console.error('[v1] failed to start: '+String(error?.stack??error));
 process.exit(1);
}
const port=await app.listen();
console.log('[v1] listening http://'+config.host+':'+port);
console.log('[v1] source kind='+config.kind+' url='+config.sourceUrl+' state='+config.stateDir);
console.log('[v1] budget='+config.budgetBytes+' bytes  (GUANCHAO_* environment overrides)');

let stopping=false;
const shutdown=async signal=>{
 if(stopping)return;
 stopping=true;
 console.log('[v1] '+signal+' received, stopping');
 try{await app.close();}catch(error){console.error('[v1] shutdown: '+String(error?.message??error));}
 process.exit(0);
};
process.on('SIGINT',()=>shutdown('SIGINT'));
process.on('SIGTERM',()=>shutdown('SIGTERM'));

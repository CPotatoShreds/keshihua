// Same-origin Node entry for v1 (V1-05): serves dist/client, the public /api
// routes and the downstream SSE stream from one process. The ingestion
// coordinator owns the source subscription; the public API reads only committed
// storage state.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openStore} from './store-client.js';
import {createSourceClient} from './transport.js';
import {backgroundTerms} from './keywords.js';
import {createContentService} from './content.js';
import {createIngest} from './ingest.js';
import {createPublicApi} from './public-api.js';

const HERE=path.dirname(fileURLToPath(import.meta.url));
const ROOT=path.resolve(HERE,'../..');
const CLIENT_DIR=path.join(ROOT,'dist','client');

const MIME={
 '.html':'text/html; charset=utf-8',
 '.js':'text/javascript; charset=utf-8',
 '.css':'text/css; charset=utf-8',
 '.json':'application/json; charset=utf-8',
 '.svg':'image/svg+xml',
 '.png':'image/png',
 '.jpg':'image/jpeg',
 '.jpeg':'image/jpeg',
 '.webp':'image/webp',
 '.woff':'font/woff',
 '.woff2':'font/woff2',
 '.ico':'image/x-icon'
};

export function loadConfig(env=process.env){
 const kind=env.GUANCHAO_SOURCE_KIND??'demo';
 const defaultState=kind==='demo'?'demo-v1':'v1';
 return {
  kind,
  sourceKind:kind,
  sourceUrl:env.GUANCHAO_SOURCE_URL??(kind==='demo'?'http://127.0.0.1:5400':null),
  sourceToken:env.GUANCHAO_SOURCE_TOKEN??(kind==='demo'?'demo':null),
  stateDir:path.resolve(env.GUANCHAO_STATE_DIR??path.join(ROOT,'server','.data',defaultState)),
  host:env.GUANCHAO_HOST??'127.0.0.1',
  port:Number(env.GUANCHAO_PORT??5300),
  budgetBytes:Number(env.GUANCHAO_DATA_BUDGET_BYTES??8*1024**3)
 };
}

function sendJson(res,status,body,extraHeaders={}){
 if(res.writableEnded)return;
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...extraHeaders});
 res.end(JSON.stringify(body));
}

function sendError(res,error){
 if(res.headersSent){res.destroy();return;}
 const status=Number(error?.status)||500;
 const code=error?.code??(status===500?'server_error':'error');
 const headers=code==='content_unconfirmed'?{'Cache-Control':'no-store'}:{};
 sendJson(res,status,{error:code,message:error?.message??null},headers);
}

function streamResponse(req,res,api){
 res.writeHead(200,{
  'Content-Type':'text/event-stream; charset=utf-8',
  'Cache-Control':'no-cache, no-transform',
  'X-Accel-Buffering':'no',
  Connection:'keep-alive'
 });
 res.write('retry: 2000\n\n');
 let closed=false;
 const send=(event,data)=>{
  if(closed||res.writableEnded)return;
  res.write('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n');
 };
 let lastMode=null,lastEpoch=null,lastSignature=null,pending=false;
 async function push(){
  if(closed||pending)return;
  pending=true;
  try{
   const status=api.status();
   if(status.mode!==lastMode){
    lastMode=status.mode;
    send('state',{mode:status.mode,confirmedThrough:status.confirmedThrough,streamId:status.streamId});
   }
   const update=await api.liveUpdate();
   if(update.signature===lastSignature)return;
   lastSignature=update.signature;
   send('heat',update.heatState);
   send('frames',{frames:update.frames,topics:update.topics,retentionStart:update.retentionStart,heatVersion:update.signature,heatState:update.heatState});
   if(update.contentEpoch!==lastEpoch){
    lastEpoch=update.contentEpoch;
    send('invalidate',{contentEpoch:update.contentEpoch});
   }
  }catch(error){
   send('state',{mode:'error',message:String(error?.message??error)});
  }finally{pending=false;}
 }
 const timer=setInterval(push,1000);
 const heartbeat=setInterval(()=>{if(!closed&&!res.writableEnded)res.write(': heartbeat\n\n');},5000);
 const cleanup=()=>{closed=true;clearInterval(timer);clearInterval(heartbeat);};
 req.on('close',cleanup);
 res.on('close',cleanup);
 void push();
}

function serveStatic(req,res,pathname){
 if(req.method!=='GET'&&req.method!=='HEAD')return false;
 let file;
 try{file=decodeURIComponent(pathname);}catch{return false;}
 if(file==='/'||!path.extname(file))file='/index.html';
 const target=path.resolve(CLIENT_DIR,'.'+file);
 if(!target.startsWith(CLIENT_DIR))return false;
 let stat;
 try{stat=fs.statSync(target);}catch{return false;}
 if(!stat.isFile())return false;
 res.writeHead(200,{
  'Content-Type':MIME[path.extname(target).toLowerCase()]??'application/octet-stream',
  'Content-Length':stat.size,
  'Cache-Control':path.extname(target)==='.html'?'no-cache':'public, max-age=300'
 });
 if(req.method==='HEAD')return res.end(),true;
 fs.createReadStream(target).pipe(res);
 return true;
}

function placeholderPage(){
 return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>观潮 v1</title>
 <style>body{font:16px/1.6 system-ui,sans-serif;margin:3rem;color:#243038}code{background:#eef2f4;padding:.1em .3em}</style>
 <h1>观潮 v1 服务已启动</h1>
 <p>前端构建目录 <code>dist/client</code> 不存在。可先运行 <code>npm run build</code>，或直接访问公共接口：</p>
 <ul><li><a href="/api/snapshot">/api/snapshot</a></li><li><a href="/api/corpus/status">/api/corpus/status</a></li>
 <li><a href="/api/heat/history?at=${Date.now()}">/api/heat/history</a></li></ul></body></html>`;
}

export async function createV1App(config=loadConfig()){
 if(!config.sourceUrl)throw new Error('GUANCHAO_SOURCE_URL is required for a platform source');
 const store=await openStore({stateDir:config.stateDir,budgetBytes:config.budgetBytes});
 const source=createSourceClient({baseUrl:config.sourceUrl,token:config.sourceToken,requireReplay:config.kind==='demo'});
 let keywordBackground;
 if(config.kind==='demo'){
  const {SUBJECT,STANCE,EMOTION,CONNECTIVE,AGREE,TAILS}=await import('../../corpus/v1/phrases/generic.js');
  const templates=[SUBJECT,STANCE,EMOTION,CONNECTIVE,AGREE,TAILS].flatMap(family=>Object.values(family).flat());
  keywordBackground=backgroundTerms(templates);
 }
 const content=createContentService({source,keywordBackground});
 let previewStatus=null;
 const ingest=createIngest({source,store,content,replayHistory:config.kind==='demo',onStatus(status){
  if(status.mode!=='live'||(previewStatus?.confirmedThrough===status.confirmedThrough&&
   previewStatus.revision===status.revision&&previewStatus.coverage===status.coverage))return;
  previewStatus=status;
  api.warmOverview();
 }});
 const api=createPublicApi({ingest,store,content,config});
 const startedAt=Date.now();

 const server=http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://localhost');
   const pathname=url.pathname;
   if(pathname==='/health'){
    const status=api.status();
    return sendJson(res,200,{ok:true,mode:status.mode,streamId:status.streamId,confirmedThrough:status.confirmedThrough,uptimeMs:Date.now()-startedAt});
   }
   if(pathname==='/api/snapshot'){
    const progress=api.status();
    if(config.kind==='demo'&&['idle','starting','backfilling'].includes(progress.mode)){
     return sendJson(res,503,{error:'preparing_demo_history',confirmedThrough:progress.confirmedThrough,events:progress.events});
    }
    return sendJson(res,200,await api.snapshot());
   }
   if(pathname==='/api/corpus/status')return sendJson(res,200,await api.corpusStatus());
   if(pathname==='/api/stream')return streamResponse(req,res,api);
   if(pathname==='/api/heat/preview')return sendJson(res,200,await api.heatPreview(Object.fromEntries(url.searchParams)));
   if(pathname==='/api/heat/history'||pathname==='/api/heat/series'){
    const params=Object.fromEntries(url.searchParams);
    const revision=params.revision;
    if(revision&&revision!=='latest'&&revision!=='original'){
     const numeric=Number(revision);
     if(!Number.isSafeInteger(numeric)||numeric<0)return sendJson(res,400,{error:'invalid_request'});
     const stored=await store.status();
     if(numeric>stored.revision)return sendJson(res,404,{error:'revision_unavailable'});
    }
    const read=pathname.endsWith('/series')?api.heatSeries:api.heatHistory;
    return sendJson(res,200,await read(params));
   }
   const route=pathname.match(/^\/api\/topic\/([^/]+)\/(history|discussion|words|word-tree)$/);
   if(route){
    const topicId=decodeURIComponent(route[1]),action=route[2];
    const params=Object.fromEntries(url.searchParams);
    if(action==='history')return sendJson(res,200,await api.topicHistory(topicId));
    if(action==='discussion')return sendJson(res,200,await api.discussion(topicId,params));
    if(action==='words')return sendJson(res,200,await api.words(topicId,params));
    return sendJson(res,200,await api.wordTree(topicId,params));
   }
   if(pathname.startsWith('/api/'))return sendJson(res,404,{error:'not_found'});
   if(serveStatic(req,res,pathname))return;
   if(pathname!=='/'&&pathname!=='/index.html')return sendJson(res,404,{error:'not_found'});
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'});
   res.end(placeholderPage());
  }catch(error){
   sendError(res,error);
  }
 });

 async function listen(){
  await new Promise((resolve,reject)=>{
   const onError=error=>{server.off('listening',onListening);reject(error);};
   const onListening=()=>{server.off('error',onError);resolve();};
   server.once('error',onError);
   server.once('listening',onListening);
   server.listen(config.port,config.host);
  });
  return server.address().port;
 }

 async function close(){
  await ingest.stop().catch(()=>{});
  if(server.closeAllConnections)server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await store.close();
 }

 ingest.start();
 // Give the first snapshot a short window so a browser loading immediately sees
 // the topic directory; an offline source still starts and reports its state.
 await new Promise(resolve=>{
  if(ingest.snapshot())return resolve();
  const timer=setTimeout(done,3000);
  const interval=setInterval(()=>{if(ingest.snapshot())done();},50);
  function done(){clearTimeout(timer);clearInterval(interval);resolve();}
 });
 return {server,ingest,store,content,api,config,listen,close,startedAt};
}

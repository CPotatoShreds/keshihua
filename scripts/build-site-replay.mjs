import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {buildV1Corpus,V1_CORPUS_VERSION} from '../corpus/v1/generate.js';
import {createDemoSource} from '../corpus/v1/serve.js';
import {createV1App,loadConfig} from '../server/v1/app.js';

const DAY=86_400_000;
const start=Date.parse('2026-11-29T00:00:00Z');
const days=7;
const end=start+days*DAY;
const requested={seed:'v1',start,days,total:700000,topicCount:114};
const exportVersion='replay-v3-'+V1_CORPUS_VERSION;
const archive=path.resolve('corpus/out/v1-7d-delivery');
const assets=path.resolve('dist/site-replay-data');
const marker=path.join(assets,'snapshot.json');

async function readJson(file){
 try{return JSON.parse(await fs.readFile(file,'utf8'));}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
}

const existing=await readJson(marker);
if(existing?.replay?.version===exportVersion&&existing.replay.end===end&&existing.heatState?.admissions?.length){
 console.log('Reusing the complete seven-day replay export.');
}else{
 const ready=await readJson(path.join(archive,'manifest.json'));
 if(!ready||ready.version!==V1_CORPUS_VERSION||
  Object.entries(requested).some(([key,value])=>ready.requested?.[key]!==value)){
  console.log('Generating the seven-day synthetic archive.');
  buildV1Corpus({out:archive,...requested});
 }
 await exportReplay();
}

async function exportReplay(){
 const root=await fs.realpath('dist').catch(async error=>{
  if(error.code!=='ENOENT')throw error;
  await fs.mkdir('dist');
  return fs.realpath('dist');
 });
 const scratch=await fs.mkdtemp(path.join(root,'.site-export-'));
 let source,app;
 async function write(name,value){
  await fs.writeFile(path.join(assets,name+'.json'),JSON.stringify(value));
 }
 try{
  await fs.mkdir(assets,{recursive:true});
  // A partial export must never be recognized as complete.
  await fs.rm(marker,{force:true});
  source=createDemoSource({dir:archive,port:0,startAt:end,includeStart:true,now:()=>0});
  const port=await source.listen();
  const sourceUrl='http://127.0.0.1:'+port;
  app=await createV1App(loadConfig({
   GUANCHAO_SOURCE_KIND:'demo',GUANCHAO_SOURCE_URL:sourceUrl,
   GUANCHAO_SOURCE_TOKEN:'demo',GUANCHAO_PORT:'0',GUANCHAO_STATE_DIR:path.join(scratch,'store')
  }));
  await app.listen();
  const deadline=Date.now()+25*60_000;
  let pages=0;
  while(app.ingest.status().mode!=='live'&&Date.now()<deadline){
   const current=app.ingest.status();
   if(current.pages-pages>=100){pages=current.pages;console.log('Confirmed archive pages: '+pages);}
   await delay(500);
  }
  if(app.ingest.status().mode!=='live')throw Error('Replay history could not be initialized.');
  const snapshot=await app.api.snapshot();
  if(app.ingest.status().confirmedThrough!==end||!snapshot.heatState.admissions?.length){
   throw Error('Incomplete replay. The local watermark is '+app.ingest.status().confirmedThrough);
  }
  delete snapshot.source.url;
  delete snapshot.heatState.source.url;
  snapshot.replay={version:exportVersion,start,end};
  snapshot.topics=snapshot.topics.filter(topic=>topic.bornAt<=end);
  for(let day=-1;day<days;day++){
   const from=day<0?start:start+day*DAY;
   const to=day<0?end:from+DAY;
   const overview=await app.api.heatPreview({from,to,points:2000});
   delete overview.source?.url;
   if(!overview.segments?.length)throw Error('Missing overview coverage for day '+day);
   await write(day<0?'overview':'overview-'+day,overview);
  }
  const revoked=new Set(source.manifest.revokedRecordIds);
  let exported=0;
  for(const topic of source.manifest.topics){
   const id=topic.topicId;
   const [latest,original]=await Promise.all(['latest','original'].map(revision=>
    app.api.heatSeries({topicId:id,from:start,to:end,points:1600,revision})));
   await write(id+'-latest',latest);
   await write(id+'-original',original);
   const lines=(await fs.readFile(path.join(archive,'discussion',id+'.ndjson'),'utf8')).trim().split('\n');
   const visible=[];
   const excluded=new Set(revoked);
   for(const line of lines){
    const record=JSON.parse(line);
    if(record.occurredAt>end)continue;
    if(record.revoked||excluded.has(record.recordId)||excluded.has(record.parentId)){
     excluded.add(record.recordId);
     continue;
    }
    const {tokens,keywords,topicId,rootId,...data}=record;
    visible.push(data);
   }
   await write(id+'-discussion',visible.filter(record=>!excluded.has(record.parentId)));
   if(++exported%20===0)console.log('Exported topic data: '+exported+'/'+snapshot.topics.length);
  }
  await write('snapshot',snapshot);
  console.log('Built seven-day replay with '+snapshot.topics.length+' topics and '+snapshot.events.length+' event bookmarks.');
 }finally{
  try{await app?.close();}
  finally{
   await source?.close();
   if(path.dirname(await fs.realpath(scratch))===root&&path.basename(scratch).startsWith('.site-export-')){
    await fs.rm(scratch,{recursive:true,force:true});
   }
  }
 }
}

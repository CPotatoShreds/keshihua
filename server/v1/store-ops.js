// SQLite state for the v1 projection. All
// methods are synchronous and run inside the storage worker; the main thread
// only sees the message protocol in store-client.js. The database keeps the
// applied cursor, dedupe records, confirmed coverage, anonymous numeric anchors,
// correction revisions and the last public values of each committed batch.
//
// No text, text tokens or credentials are stored here.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {stableStringify} from '../../shared/v1/contract.js';
import {RETENTION} from '../../shared/catalog.js';
import {PROJECTOR_VERSION,buildFrameSeries,buildSeries,deltasFor,pointValues,projectHeatSamples,recentPublications,UNLABELED} from './model.js';
import {advanceOverviewRank} from './overview-rank.js';

const SCHEMA_VERSION=1;
const DAY=86400000;

const SCHEMA=`
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cursors(
 stream_id TEXT PRIMARY KEY,
 cursor TEXT,
 confirmed_through INTEGER,
 earliest_cursor TEXT,
 segment_id TEXT
);
CREATE TABLE IF NOT EXISTS segments(
 segment_id TEXT PRIMARY KEY,
 stream_id TEXT NOT NULL,
 from_second INTEGER NOT NULL,
 to_second INTEGER,
 reset INTEGER NOT NULL DEFAULT 0,
 gap_from INTEGER,
 gap_to INTEGER,
 reason TEXT,
 created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS anchors_latest(
 segment_id TEXT NOT NULL,
 topic_id TEXT NOT NULL,
 time INTEGER NOT NULL,
 viewpoint TEXT NOT NULL,
 emotion TEXT NOT NULL,
 heat REAL NOT NULL,
 publications INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(segment_id,topic_id,time,viewpoint,emotion)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS anchors_original(
 segment_id TEXT NOT NULL,
 topic_id TEXT NOT NULL,
 time INTEGER NOT NULL,
 viewpoint TEXT NOT NULL,
 emotion TEXT NOT NULL,
 heat REAL NOT NULL,
 publications INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(segment_id,topic_id,time,viewpoint,emotion)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sealed(
 segment_id TEXT NOT NULL,
 topic_id TEXT NOT NULL,
 time INTEGER NOT NULL,
 revision INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(segment_id,topic_id,time)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS dedupe(
 event_id TEXT PRIMARY KEY,
 fingerprint TEXT NOT NULL,
 occurred_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS corrections(
 revision INTEGER PRIMARY KEY,
 received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS correction_changes(
 revision INTEGER NOT NULL,
 segment_id TEXT NOT NULL,
 topic_id TEXT NOT NULL,
 time INTEGER NOT NULL,
 viewpoint TEXT NOT NULL,
 emotion TEXT NOT NULL,
 heat REAL NOT NULL,
 publications INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(revision,segment_id,topic_id,time,viewpoint,emotion)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS overview_admissions(topic_id TEXT PRIMARY KEY,admitted_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS overview_progress(segment_id TEXT PRIMARY KEY,through_second INTEGER NOT NULL,revision INTEGER NOT NULL,scores TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS anchors_latest_topic ON anchors_latest(segment_id,topic_id,time);
CREATE INDEX IF NOT EXISTS anchors_original_topic ON anchors_original(segment_id,topic_id,time);
CREATE INDEX IF NOT EXISTS correction_changes_time ON correction_changes(segment_id,topic_id,time);
CREATE INDEX IF NOT EXISTS anchors_latest_segment_time ON anchors_latest(segment_id,time);
CREATE INDEX IF NOT EXISTS anchors_original_segment_time ON anchors_original(segment_id,time);
CREATE INDEX IF NOT EXISTS sealed_segment_time ON sealed(segment_id,time);
CREATE INDEX IF NOT EXISTS anchors_latest_time ON anchors_latest(time);
CREATE INDEX IF NOT EXISTS anchors_original_time ON anchors_original(time);
CREATE INDEX IF NOT EXISTS sealed_time ON sealed(time);
CREATE INDEX IF NOT EXISTS correction_changes_plain_time ON correction_changes(time);
CREATE INDEX IF NOT EXISTS dedupe_occurred ON dedupe(occurred_at);
`;

const metaValue=(db,key,fallback=null)=>{
 const row=db.prepare('SELECT value FROM meta WHERE key=?').get(key);
 return row?row.value:fallback;
};
const setMeta=(db,key,value)=>{
 db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,String(value));
};

export class StoreOps{
 constructor({db,dbPath,stateDir,budgetBytes=8*1024**3,retention=RETENTION,now=Date.now()}={}){
  this.db=db;
  this.statements=new Map();
  this.dbPath=dbPath;
  this.stateDir=stateDir;
  this.budgetBytes=budgetBytes;
  this.retention=retention;
  this.now=now;
  this.closed=false;
 }

 stmt(sql){
  let statement=this.statements.get(sql);
  if(!statement){statement=this.db.prepare(sql);this.statements.set(sql,statement);}
  return statement;
 }

 // ---- open -------------------------------------------------------------
 open(){
  const info=this.info();
  const segments=this.segments();
  const gaps=segments.filter(segment=>segment.gapFrom!==null).map(segment=>({from:segment.gapFrom,to:segment.gapTo,reason:segment.reason??'unrecoverable'}));
  return {
   ...info,
   catalog:JSON.parse(metaValue(this.db,'platformCatalog','null')),
   projectorVersion:metaValue(this.db,'projectorVersion',PROJECTOR_VERSION),
   segments,
   gaps,
   recovery:{
    earliestAfter:metaValue(this.db,'earliestCursor',null),
    earliestEventTime:null,
    originComplete:!segments.some(segment=>segment.reset),
    restartAfter:info.cursor
   }
  };
 }

 info(){
  const rows=this.stmt('SELECT stream_id,cursor,confirmed_through,segment_id,earliest_cursor FROM cursors').all();
  const active=metaValue(this.db,'activeStreamId',rows[0]?.stream_id??null);
  const current=rows.find(row=>row.stream_id===active)??rows[0]??null;
  return {
   schemaVersion:Number(metaValue(this.db,'schemaVersion',SCHEMA_VERSION)),
   sourceId:metaValue(this.db,'sourceId',null),
   streamId:current?.stream_id??null,
   cursor:current?.cursor??null,
   confirmedThrough:current?.confirmed_through??null,
   earliestCursor:current?.earliest_cursor??null,
   segmentId:current?.segment_id??null,
   revision:Number(metaValue(this.db,'lastRevision',0)),
   degraded:metaValue(this.db,'degraded','0')==='1',
   bytes:this.bytes(),
   budgetBytes:this.budgetBytes,
   stateDir:this.stateDir,
   streams:rows.length
  };
 }

 bytes(){
  let total=0;
  for(const suffix of ['','-wal','-shm']){
   try{total+=fs.statSync(this.dbPath+suffix).size;}catch{}
  }
  return total;
 }

 segments(streamId=null){
  const rows=streamId
   ?this.stmt('SELECT * FROM segments WHERE stream_id=? ORDER BY from_second').all(streamId)
   :this.stmt('SELECT * FROM segments ORDER BY from_second').all();
  return rows.map(row=>({
   segmentId:row.segment_id,
   streamId:row.stream_id,
   from:row.from_second,
   to:row.to_second,
   reset:row.reset===1,
   gapFrom:row.gap_from,
   gapTo:row.gap_to,
   reason:row.reason
  }));
 }

 coverage(){
  const segments=this.segments().map(segment=>({segmentId:segment.segmentId,from:segment.from,to:segment.to,reset:segment.reset}));
  const gaps=this.segments().filter(segment=>segment.gapFrom!==null).map(segment=>({from:segment.gapFrom,to:segment.gapTo,reason:segment.reason??'unrecoverable'}));
  return {segments,gaps};
 }

 // ---- segment lifecycle ------------------------------------------------
 beginSegment({streamId,sourceId,cursor=null,confirmedThrough=null,gap=null,reset=Boolean(gap),from:startAt=null,previousThrough=null,catalog=null}={}){
  if(!streamId)throw Object.assign(new Error('streamId required'),{code:'invalid_request'});
  // A new stream generation still belongs to the same source: close whatever
  // segment was open, not only a segment with the same stream id.
  const previous=this.stmt('SELECT * FROM segments WHERE to_second IS NULL ORDER BY created_at DESC LIMIT 1').get();
  const counter=Number(metaValue(this.db,'segmentCounter','0'))+1;
  const segmentId='segment-'+counter;
  const from=startAt??gap?.to??confirmedThrough??this.now;
  if(previous&&previous.to_second===null){
   const end=Math.min(previousThrough??gap?.from??from,this.confirmedFor(previous)??previous.from_second-1);
   this.stmt('UPDATE segments SET to_second=? WHERE segment_id=?').run(end,previous.segment_id);
  }
  this.stmt('INSERT INTO segments(segment_id,stream_id,from_second,to_second,reset,gap_from,gap_to,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
   .run(segmentId,streamId,from,null,reset?1:0,gap?.from??null,gap?.to??null,gap?.reason??null,this.now);
  const earliest=this.stmt('SELECT earliest_cursor FROM cursors WHERE stream_id=?').get(streamId)?.earliest_cursor??cursor??null;
  this.stmt(`INSERT INTO cursors(stream_id,cursor,confirmed_through,earliest_cursor,segment_id) VALUES(?,?,?,?,?)
   ON CONFLICT(stream_id) DO UPDATE SET cursor=excluded.cursor,confirmed_through=excluded.confirmed_through,earliest_cursor=excluded.earliest_cursor,segment_id=excluded.segment_id`)
   .run(streamId,cursor,confirmedThrough,earliest,segmentId);
  setMeta(this.db,'segmentCounter',counter);
  if(sourceId)setMeta(this.db,'sourceId',sourceId);
  if(catalog)setMeta(this.db,'platformCatalog',JSON.stringify(catalog));
  setMeta(this.db,'activeStreamId',streamId);
  setMeta(this.db,'degraded','0');
  return {segmentId,from,reset};
 }

 segmentAt(streamId,time){
  const row=this.stmt('SELECT * FROM segments WHERE stream_id=? AND from_second<=? ORDER BY from_second DESC,created_at DESC LIMIT 1').get(streamId,time);
  if(!row)return null;
  if(row.to_second!==null&&time>row.to_second)return null;
  if(row.gap_from!==null&&time>=row.gap_from&&time<(row.gap_to??Infinity))return null;
  return row;
 }

 // Old segments stay readable after a new stream generation, so point reads
 // look across all segments and take the newest one that covers the instant.
 segmentAtAny(time){
  const rows=this.stmt('SELECT * FROM segments WHERE from_second<=? ORDER BY created_at DESC,from_second DESC').all(time);
  for(const row of rows){
   if(row.to_second!==null&&time>row.to_second)continue;
   if(row.gap_from!==null&&time>=row.gap_from&&time<(row.gap_to??Infinity))continue;
   return row;
  }
  return null;
 }

 confirmedFor(segment){
  if(segment.to_second!==null)return segment.to_second;
  return this.stmt('SELECT confirmed_through FROM cursors WHERE stream_id=?').get(segment.stream_id)?.confirmed_through??null;
 }

 // ---- batch application ------------------------------------------------
 applyBatch({sourceId,streamId,expectedCursor=null,events=[],skipMissingHistory=false}={}){
  if(!streamId)throw Object.assign(new Error('streamId required'),{code:'invalid_request'});
  if(!Array.isArray(events))throw Object.assign(new Error('events required'),{code:'invalid_request'});
  const before=this.stmt('SELECT * FROM cursors WHERE stream_id=?').get(streamId);
  if(expectedCursor!==null&&before&&before.cursor!==null&&expectedCursor!==before.cursor){
   return {stale:true,cursor:before.cursor,confirmedThrough:before.confirmed_through,segmentId:before.segment_id};
  }
  if(!before){
   throw Object.assign(new Error('segment not started for '+streamId),{code:'no_segment'});
  }
  let segmentId=before.segment_id;
  const previousConfirmed=before.confirmed_through;
  let lastRevision=Number(metaValue(this.db,'lastRevision','0'));
  let confirmedThrough=before.confirmed_through;
  let cursor=before.cursor;
  let duplicates=0;
  this.db.exec('BEGIN IMMEDIATE');
  try{
   for(const event of events){
    const fingerprint=stableStringify(event);
    const known=this.stmt('SELECT fingerprint FROM dedupe WHERE event_id=?').get(event.eventId);
    if(known){
     if(known.fingerprint!==fingerprint)throw Object.assign(new Error('event '+event.eventId+' was delivered with different content'),{code:'event_id_conflict'});
     duplicates++;
     // A page made only of re-delivered events still advances the persisted
     // cursor to the page boundary; replay pages always move forward.
     cursor=event.cursor??cursor;
     continue;
    }
    for(const delta of deltasFor(event)){
     const owner=this.segmentAt(streamId,delta.time);
     if(!owner&&skipMissingHistory&&event.type==='metric.corrected')continue;
     if(!owner)throw Object.assign(new Error('no segment covers '+new Date(delta.time).toISOString()),{code:'no_segment'});
     this.stmt(`INSERT INTO anchors_latest(segment_id,topic_id,time,viewpoint,emotion,heat,publications) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(segment_id,topic_id,time,viewpoint,emotion) DO UPDATE SET heat=heat+excluded.heat,publications=publications+excluded.publications`)
      .run(owner.segment_id,delta.topicId,delta.time,delta.viewpointId??UNLABELED,delta.emotionId??UNLABELED,delta.heat,delta.publications);
     if(event.type==='metric.corrected'){
      this.stmt(`INSERT INTO correction_changes(revision,segment_id,topic_id,time,viewpoint,emotion,heat,publications) VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(revision,segment_id,topic_id,time,viewpoint,emotion) DO UPDATE SET heat=heat+excluded.heat,publications=publications+excluded.publications`)
       .run(event.data.revision,owner.segment_id,delta.topicId,delta.time,delta.viewpointId??UNLABELED,delta.emotionId??UNLABELED,delta.heat,delta.publications);
     }
    }
    if(event.type==='metric.corrected'&&Number.isSafeInteger(event.data?.revision)){
     lastRevision=Math.max(lastRevision,event.data.revision);
     this.stmt('INSERT OR IGNORE INTO corrections(revision,received_at) VALUES(?,?)').run(event.data.revision,this.now);
     setMeta(this.db,'lastRevision',lastRevision);
    }
    if(event.type==='stream.watermark'&&Number.isSafeInteger(event.data?.confirmedThrough)){
     confirmedThrough=Math.max(confirmedThrough??0,event.data.confirmedThrough);
     // Seal at the watermark's position in stream order: a correction that is
     // delivered after the watermark must not enter the original value.
     this.seal(streamId,confirmedThrough,lastRevision);
     this.advanceOverviewAdmissions(confirmedThrough,lastRevision);
    }
    this.stmt('INSERT INTO dedupe(event_id,fingerprint,occurred_at) VALUES(?,?,?)').run(event.eventId,fingerprint,event.occurredAt);
    cursor=event.cursor??cursor;
   }
   if(confirmedThrough!==null){
    this.seal(streamId,confirmedThrough,lastRevision);
    this.advanceOverviewAdmissions(confirmedThrough,lastRevision);
   }
   this.stmt('UPDATE cursors SET cursor=?,confirmed_through=? WHERE stream_id=?').run(cursor,confirmedThrough,streamId);
   this.prune(confirmedThrough);
   if(this.bytes()>this.budgetBytes){
    setMeta(this.db,'degraded','1');
    confirmedThrough=previousConfirmed;
    this.stmt('UPDATE cursors SET cursor=?,confirmed_through=? WHERE stream_id=?').run(before.cursor,previousConfirmed,streamId);
   }
   this.db.exec('COMMIT');
  }catch(error){
   this.db.exec('ROLLBACK');
   throw error;
  }
  const info=this.info();
  return {
   cursor,
   confirmedThrough:this.stmt('SELECT confirmed_through FROM cursors WHERE stream_id=?').get(streamId).confirmed_through,
   revision:lastRevision,
   segmentId,
   duplicates,
   degraded:info.degraded,
   bytes:info.bytes,
   coverage:this.coverage()
  };
 }

 advanceOverviewAdmissions(confirmedThrough,revision){
  if(!Number.isSafeInteger(confirmedThrough))return;
  const partitions=this.stmt(`SELECT s.segment_id,s.from_second,s.to_second,p.through_second,p.revision,p.scores
   FROM segments s LEFT JOIN overview_progress p ON p.segment_id=s.segment_id
   WHERE s.from_second<=? AND (s.to_second IS NULL OR s.to_second>=?) ORDER BY s.from_second,s.created_at`)
   .all(confirmedThrough,this.retention?confirmedThrough-this.retention:0);
  let admitted;
  for(const partition of partitions){
   const end=Math.floor(Math.min(partition.to_second??confirmedThrough,confirmedThrough)/1000)*1000;
   if(end<partition.from_second||partition.revision===revision&&partition.through_second>=end)continue;
   if(!admitted)admitted=new Set(this.stmt('SELECT topic_id FROM overview_admissions').all().map(row=>row.topic_id));
   const resume=partition.revision===revision;
   const scores=new Map(resume?JSON.parse(partition.scores):[]);
   const after=resume?partition.through_second:partition.from_second-1;
   const rows=this.stmt(`SELECT time,topic_id,SUM(heat) AS heat FROM anchors_latest
    WHERE segment_id=? AND time>? AND time<=? GROUP BY time,topic_id ORDER BY time,topic_id`)
    .iterate(partition.segment_id,after,end);
   advanceOverviewRank(rows,scores,admitted,(id,time)=>{
    this.stmt('INSERT OR IGNORE INTO overview_admissions(topic_id,admitted_at) VALUES(?,?)').run(id,time);
   });
   this.stmt(`INSERT INTO overview_progress(segment_id,through_second,revision,scores) VALUES(?,?,?,?)
    ON CONFLICT(segment_id) DO UPDATE SET through_second=excluded.through_second,revision=excluded.revision,scores=excluded.scores`)
    .run(partition.segment_id,end,revision,JSON.stringify([...scores]));
  }
 }

 readOverviewAdmissions({at}={}){
  const revision=Number(metaValue(this.db,'lastRevision','0'));
  // Backfill older databases from their confirmed numeric history on first read.
  this.db.exec('BEGIN IMMEDIATE');
  try{
   this.advanceOverviewAdmissions(at,revision);
   this.db.exec('COMMIT');
  }catch(error){
   this.db.exec('ROLLBACK');
   throw error;
  }
  return this.stmt('SELECT topic_id AS id,admitted_at AS at FROM overview_admissions WHERE admitted_at<=? ORDER BY rowid').all(at)
   .map(({id,at:admittedAt})=>({id,at:admittedAt}));
 }

 seal(streamId,confirmedThrough,lastRevision){
  const segments=this.stmt('SELECT segment_id,from_second,to_second FROM segments WHERE stream_id=? AND from_second<=?').all(streamId,confirmedThrough);
  for(const segment of segments){
   const upper=segment.to_second===null?confirmedThrough:Math.min(confirmedThrough,segment.to_second);
   const lower=this.stmt('SELECT COALESCE(MAX(time),?) AS lower FROM sealed WHERE segment_id=?').get(segment.from_second-1,segment.segment_id).lower;
   if(upper<=lower)continue;
   const pending=this.stmt(`SELECT DISTINCT topic_id,time FROM anchors_latest
    WHERE segment_id=? AND time>? AND time<=?
    AND NOT EXISTS(SELECT 1 FROM sealed s WHERE s.segment_id=anchors_latest.segment_id AND s.topic_id=anchors_latest.topic_id AND s.time=anchors_latest.time)`).all(segment.segment_id,lower,upper);
   for(const row of pending){
    this.stmt(`INSERT OR IGNORE INTO anchors_original(segment_id,topic_id,time,viewpoint,emotion,heat,publications)
     SELECT segment_id,topic_id,time,viewpoint,emotion,heat,publications FROM anchors_latest
     WHERE segment_id=? AND topic_id=? AND time=?`).run(segment.segment_id,row.topic_id,row.time);
    this.stmt('INSERT OR IGNORE INTO sealed(segment_id,topic_id,time,revision) VALUES(?,?,?,?)')
     .run(segment.segment_id,row.topic_id,row.time,lastRevision);
   }
  }
 }

  prune(confirmedThrough){
  if(confirmedThrough===null||!this.retention)return;
  const cutoff=confirmedThrough-this.retention;
  if(cutoff<=0)return;
  this.stmt('DELETE FROM anchors_latest WHERE time<?').run(cutoff);
  this.stmt('DELETE FROM anchors_original WHERE time<?').run(cutoff);
  this.stmt('DELETE FROM sealed WHERE time<?').run(cutoff);
  this.stmt('DELETE FROM correction_changes WHERE time<?').run(cutoff);
  this.stmt('DELETE FROM dedupe WHERE occurred_at<?').run(cutoff);
 }

 // ---- reads ------------------------------------------------------------
 resolveRevision(revision){
  const raw=revision??'latest';
  if(raw==='latest'||raw==='original')return {kind:raw,selected:raw,last:Number(metaValue(this.db,'lastRevision','0'))};
  const parsed=Number(raw);
  if(!Number.isSafeInteger(parsed)||parsed<0)throw Object.assign(new Error('revision must be latest, original or a version number'),{code:'invalid_request'});
  return {kind:'number',selected:parsed,last:Number(metaValue(this.db,'lastRevision','0'))};
 }

 anchorsFor(segmentId,topicId,upTo,revision){
  if(revision.kind==='latest'){
   return this.stmt('SELECT time,viewpoint,emotion,heat,publications FROM anchors_latest WHERE segment_id=? AND topic_id=? AND time<=? ORDER BY time')
    .all(segmentId,topicId,upTo);
  }
  const original=this.stmt('SELECT time,viewpoint,emotion,heat,publications FROM anchors_original WHERE segment_id=? AND topic_id=? AND time<=? ORDER BY time')
   .all(segmentId,topicId,upTo);
  if(revision.kind==='original')return original;
  const sealed=new Map();
  for(const row of this.stmt('SELECT time,revision FROM sealed WHERE segment_id=? AND topic_id=?').all(segmentId,topicId))sealed.set(row.time,row.revision);
  const extra=this.stmt('SELECT time,viewpoint,emotion,heat,publications,revision FROM correction_changes WHERE segment_id=? AND topic_id=? AND time<=? AND revision<=? ORDER BY time')
   .all(segmentId,topicId,upTo,revision.selected)
   .filter(row=>row.revision>(sealed.get(row.time)??0))
   .map(({revision:ignored,...row})=>row);
  if(!extra.length)return original;
  const merged=new Map();
  for(const row of [...original,...extra]){
   const key=row.time+'\u0000'+row.viewpoint+'\u0000'+row.emotion;
   const current=merged.get(key);
   if(current){current.heat+=row.heat;current.publications+=row.publications;}
   else merged.set(key,{...row});
  }
  return [...merged.values()].sort((a,b)=>a.time-b.time);
 }

 readPoint({topicId,at,revision='latest',windowMs=3600000}={}){
  if(!topicId)throw Object.assign(new Error('topicId required'),{code:'invalid_request'});
  if(!Number.isSafeInteger(at))throw Object.assign(new Error('at required'),{code:'invalid_request'});
  const time=Math.floor(at/1000)*1000;
  const segment=this.segmentAtAny(time);
  const coverage=this.coverage();
  const selected=this.resolveRevision(revision);
  if(!segment)return {available:false,reason:time<(coverage.segments[0]?.from??Infinity)?'before_coverage':'gap',time,topicId,revision:selected.selected,coverage};
  const confirmed=this.confirmedFor(segment);
  if(confirmed===null||time>confirmed)return {available:false,reason:'unconfirmed',time,topicId,revision:selected.selected,coverage};
  const anchors=this.anchorsFor(segment.segment_id,topicId,time,selected);
  const point=pointValues(anchors,time,windowMs);
  return {
   available:true,
   time,
   topicId,
   revision:selected.selected,
   selectedRevision:selected.selected,
   historyRevision:selected.last,
   heat:point.heat,
   viewpoint:point.viewpoint,
   viewpointRecent:point.viewpointRecent,
   emotion:point.emotion,
   publications:point.publications,
   publicationsRecent:recentPublications(anchors,time,windowMs),
   coverage:{...coverage,segmentId:segment.segment_id}
  };
 }

 readRange({topicId,from,to,step=1000,revision='latest',segmentId=null}={}){
  if(!topicId)throw Object.assign(new Error('topicId required'),{code:'invalid_request'});
  const requestedStart=segmentId?Math.ceil(Number(from)/1000)*1000:Math.floor((Number(from)||0)/step)*step;
  const coverage=this.coverage();
  const selected=this.resolveRevision(revision);
  let segment=segmentId?this.stmt('SELECT * FROM segments WHERE segment_id=?').get(segmentId):this.segmentAtAny(requestedStart);
  let start=segmentId&&segment?Math.max(requestedStart,Math.ceil(segment.from_second/1000)*1000):requestedStart;
  if(!segment){
   if(segmentId)return {available:false,reason:'gap',topicId,coverage};
   // The window may begin before recorded coverage; clip to the first covered
   // segment instead of declaring the whole range unavailable.
   segment=this.segmentAtAny(Number(to)||requestedStart);
   if(segment)start=Math.max(requestedStart,segment.from_second);
  }
  if(!segment)return {available:false,reason:'gap',from:requestedStart,to:Number(to)||requestedStart,topicId,revision:selected.selected,coverage};
  const confirmed=this.confirmedFor(segment)??0;
  const segmentEnd=segment.to_second===null?confirmed:Math.min(confirmed,segment.to_second);
  const maxEnd=Math.min(Number(to)||segmentEnd,segmentEnd);
  const end=segmentId?Math.floor(maxEnd/1000)*1000:maxEnd;
  if(end<start)return {available:false,reason:'gap',from:start,to:end,topicId,revision:selected.selected,coverage};
  const anchors=this.anchorsFor(segment.segment_id,topicId,end,selected);
  const times=[];
  for(let time=start;time<=end;time+=step)times.push(time);
  if(segmentId&&times.at(-1)<end)times.push(end);
  const series=buildSeries(anchors,times);
  return {
   available:true,
   from:start,
   to:end,
   step,
   topicId,
   revision:selected.selected,
   historyRevision:selected.last,
   times,
   series,
   coverage:{...coverage,segmentId:segment.segment_id}
  };
 }

 readCoverage(){return this.coverage();}

 readPreview({segmentId,topicId,times,after=null,heat=0,revision}={}){
  const to=times.at(-1);
  if(this.resolveRevision('latest').last!==revision)return null;
  const anchors=(after===null
   ?this.stmt('SELECT time,heat FROM anchors_latest WHERE segment_id=? AND topic_id=? AND time<=? ORDER BY time').all(segmentId,topicId,to)
   :this.stmt('SELECT time,heat FROM anchors_latest WHERE segment_id=? AND topic_id=? AND time>? AND time<=? ORDER BY time').all(segmentId,topicId,after,to));
  return projectHeatSamples(anchors,times,heat,after);
 }

 readFrames({topicId,from,to,step=60000,revision='latest',windowMs=3600000,includeEmotions=false,segmentId=null}={}){
  if(!topicId)throw Object.assign(new Error('topicId required'),{code:'invalid_request'});
  const requestedStart=segmentId?Math.ceil(Number(from)/1000)*1000:Math.floor((Number(from)||0)/step)*step;
  const coverage=this.coverage();
  const selected=this.resolveRevision(revision);
  let segment=segmentId?this.stmt('SELECT * FROM segments WHERE segment_id=?').get(segmentId):this.segmentAtAny(requestedStart);
  let start=segmentId&&segment?Math.max(requestedStart,Math.ceil(segment.from_second/1000)*1000):requestedStart;
  if(!segment){
   if(segmentId)return {available:false,reason:'gap',topicId,coverage};
   segment=this.segmentAtAny(Number(to)||requestedStart);
   if(segment)start=Math.max(requestedStart,segment.from_second);
  }
  if(!segment)return {available:false,reason:'gap',from:requestedStart,to:Number(to)||requestedStart,topicId,revision:selected.selected,coverage};
  const confirmed=this.confirmedFor(segment)??0;
  const segmentEnd=segment.to_second===null?confirmed:Math.min(confirmed,segment.to_second);
  const maxEnd=Math.min(Number(to)||segmentEnd,segmentEnd);
  const end=segmentId?Math.floor(maxEnd/1000)*1000:maxEnd;
  if(end<start)return {available:false,reason:'gap',from:start,to:end,topicId,revision:selected.selected,coverage};
  const anchors=this.anchorsFor(segment.segment_id,topicId,end,selected);
  const times=[];
  for(let time=start;time<=end;time+=step)times.push(time);
  if(segmentId&&times.at(-1)<end)times.push(end);
  const frames=buildFrameSeries(anchors,times,windowMs,includeEmotions);
  return {
   available:true,
   from:start,
   to:end,
   step,
   topicId,
   revision:selected.selected,
   historyRevision:selected.last,
   ...frames,
   coverage:{...coverage,segmentId:segment.segment_id}
  };
 }

 // ---- checkpoint -------------------------------------------------------
 exportCheckpoint(file){
  const target=typeof file==='string'?file:file?.file??null;
  const payload={
   format:'guanchao-v1-checkpoint',
   version:SCHEMA_VERSION,
   projectorVersion:metaValue(this.db,'projectorVersion',PROJECTOR_VERSION),
   sourceId:metaValue(this.db,'sourceId',null),
   streamId:metaValue(this.db,'activeStreamId',null),
   exportedAt:this.now,
   meta:Object.fromEntries(this.stmt('SELECT key,value FROM meta').all().map(row=>[row.key,row.value])),
   cursors:this.stmt('SELECT * FROM cursors').all(),
   segments:this.stmt('SELECT * FROM segments').all(),
   anchorsLatest:this.stmt('SELECT * FROM anchors_latest').all(),
   anchorsOriginal:this.stmt('SELECT * FROM anchors_original').all(),
   sealed:this.stmt('SELECT * FROM sealed').all(),
   dedupe:this.stmt('SELECT * FROM dedupe').all(),
   corrections:this.stmt('SELECT * FROM corrections').all(),
   correctionChanges:this.stmt('SELECT * FROM correction_changes').all(),
   overviewAdmissions:this.stmt('SELECT * FROM overview_admissions ORDER BY rowid').all(),
   overviewProgress:this.stmt('SELECT * FROM overview_progress').all()
  };
  const checksum=crypto.createHash('sha256').update(stableStringify(payload)).digest('hex');
  const document={...payload,checksum};
  if(target)fs.writeFileSync(target,JSON.stringify(document));
  return {file:target,checksum,bytes:Buffer.byteLength(JSON.stringify(document)),cursor:metaValue(this.db,'earliestCursor',null)};
 }

 importCheckpoint(source){
  const document=typeof source==='string'?JSON.parse(fs.readFileSync(source,'utf8'))
   :source?.document??(source?.file?JSON.parse(fs.readFileSync(source.file,'utf8')):source);
  if(!document||document.format!=='guanchao-v1-checkpoint')throw Object.assign(new Error('not a v1 checkpoint'),{code:'invalid_checkpoint'});
  const {checksum,...payload}=document;
  const actual=crypto.createHash('sha256').update(stableStringify(payload)).digest('hex');
  if(actual!==checksum)throw Object.assign(new Error('checkpoint checksum mismatch'),{code:'checkpoint_checksum'});
  if(payload.version!==SCHEMA_VERSION)throw Object.assign(new Error('checkpoint schema '+payload.version+' is not supported'),{code:'checkpoint_version'});
  if(payload.projectorVersion!==PROJECTOR_VERSION)throw Object.assign(new Error('checkpoint projector '+payload.projectorVersion+' is not supported'),{code:'checkpoint_version'});
  const currentSource=metaValue(this.db,'sourceId',null);
  if(currentSource&&payload.sourceId&&currentSource!==payload.sourceId)throw Object.assign(new Error('checkpoint source mismatch'),{code:'checkpoint_source'});
  this.db.exec('BEGIN IMMEDIATE');
  try{
   for(const table of ['meta','cursors','segments','anchors_latest','anchors_original','sealed','dedupe','corrections','correction_changes','overview_admissions','overview_progress'])this.db.exec('DELETE FROM '+table);
   for(const [key,value] of Object.entries(payload.meta??{}))this.stmt('INSERT INTO meta(key,value) VALUES(?,?)').run(key,String(value));
   const insert=(table,columns,rows)=>{
    const statement=this.stmt('INSERT INTO '+table+'('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')');
    for(const row of rows??[])statement.run(...columns.map(column=>row[column]));
   };
   insert('cursors',['stream_id','cursor','confirmed_through','earliest_cursor','segment_id'],payload.cursors);
   insert('segments',['segment_id','stream_id','from_second','to_second','reset','gap_from','gap_to','reason','created_at'],payload.segments);
   const anchorColumns=['segment_id','topic_id','time','viewpoint','emotion','heat','publications'];
   insert('anchors_latest',anchorColumns,payload.anchorsLatest);
   insert('anchors_original',anchorColumns,payload.anchorsOriginal);
   insert('sealed',['segment_id','topic_id','time','revision'],payload.sealed);
   insert('dedupe',['event_id','fingerprint','occurred_at'],payload.dedupe);
   insert('corrections',['revision','received_at'],payload.corrections);
   insert('correction_changes',['revision','segment_id','topic_id','time','viewpoint','emotion','heat','publications'],payload.correctionChanges);
   insert('overview_admissions',['topic_id','admitted_at'],payload.overviewAdmissions);
   insert('overview_progress',['segment_id','through_second','revision','scores'],payload.overviewProgress);
   this.db.exec('COMMIT');
  }catch(error){
   this.db.exec('ROLLBACK');
   throw error;
  }
  return this.open();
 }

 status(){
  const info=this.info();
  return {
   ...info,
   projectorVersion:metaValue(this.db,'projectorVersion',PROJECTOR_VERSION),
   coverage:this.coverage(),
   events:Number(this.stmt('SELECT COUNT(*) AS count FROM dedupe').get().count),
   anchors:Number(this.stmt('SELECT COUNT(*) AS count FROM anchors_latest').get().count),
   segments:Number(this.stmt('SELECT COUNT(*) AS count FROM segments').get().count)
  };
 }

 close(){
  if(this.closed)return;
  this.closed=true;
  try{this.db.close();}catch{}
 }
}

export function openStoreOps(options){
 if(!options?.stateDir)throw new Error('stateDir required');
 const stateDir=path.resolve(options.stateDir);
 fs.mkdirSync(stateDir,{recursive:true});
 const dbPath=path.join(stateDir,'v1-state.db');
 const db=new DatabaseSync(dbPath);
 db.exec('PRAGMA journal_mode=WAL');
 db.exec('PRAGMA synchronous=NORMAL');
 db.exec('PRAGMA foreign_keys=OFF');
 db.exec(SCHEMA);
 if(!metaValue(db,'schemaVersion'))setMeta(db,'schemaVersion',SCHEMA_VERSION);
 if(!metaValue(db,'projectorVersion'))setMeta(db,'projectorVersion',options.projectorVersion??PROJECTOR_VERSION);
 if(!metaValue(db,'segmentCounter'))setMeta(db,'segmentCounter','0');
 if(!metaValue(db,'lastRevision'))setMeta(db,'lastRevision','0');
 if(!metaValue(db,'degraded'))setMeta(db,'degraded','0');
 return new StoreOps({db,dbPath,stateDir,budgetBytes:options.budgetBytes,retention:options.retention,now:options.now});
}

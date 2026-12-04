// Shared v1 contract for the platform API in DATA.md#12 and V1-CONTRACT.md.
// Validators are pure and only report issues; `applyEvent` is the single place
// that advances stream state, so replay, live SSE and the contract tests share
// one interpretation of dedupe, cursor progress and watermark rules.

export const CONTRACT_VERSION=1;
export const LAYERS=['post','comment','reply'];
export const METRICS=['views','likes','reposts'];
export const CORRECTABLE_METRICS=[...METRICS,'publications'];
export const VISIBILITIES=['public','hidden','deleted','replaced'];
export const EVENT_TYPES=['topic.upsert','record.published','interaction.delta','record.visibility','metric.corrected','stream.watermark'];

// Platform-reported error codes and the HTTP status the first version uses.
export const PLATFORM_ERRORS={
 invalid_request:{status:400},
 unauthorized:{status:401},
 topic_not_found:{status:404},
 stream_changed:{status:409},
 cursor_expired:{status:410},
 invalid_cursor:{status:400}
};

export const LIMITS={
 replayEvents:1000,
 replayBytes:4*1024*1024,
 sseFrameBytes:256*1024,
 discussionPage:20,
 discussionPageMax:40,
 heartbeatMs:5000,
 lostConnectionMs:15000
};

// Public metrics by layer (DATA.md §4): comment and reply views are internal
// latent variables and must never appear in a public response.
export const PUBLIC_METRICS={post:['views','likes','reposts','comments'],comment:['likes','replies'],reply:['likes']};
export const INTERNAL_METRICS=['impressions','position'];

// `stop` means the subscription must stop and keep the last committed state;
// `retry_smaller` is a recoverable page-size condition; `request` rejects the
// caller's request without touching ingestion; `warn` only records evidence.
export const FAILURES={
 invalid_response:'stop',
 contract_version_unsupported:'stop',
 source_mismatch:'stop',
 stream_changed:'stop',
 cursor_expired:'stop',
 unauthorized:'stop',
 unknown_event_type:'stop',
 event_id_conflict:'stop',
 cursor_conflict:'stop',
 cursor_stalled:'stop',
 cursor_regressed:'stop',
 watermark_regressed:'stop',
 topic_revision_regressed:'stop',
 content_revision_regressed:'stop',
 correction_revision_regressed:'stop',
 late_event_after_watermark:'stop',
 invalid_field:'stop',
 invalid_request:'request',
 invalid_cursor:'request',
 topic_not_found:'request',
 invalid_json:'stop',
 sse_id_mismatch:'stop',
 sse_id_missing:'stop',
 sse_frame_too_large:'stop',
 sse_unknown_frame:'stop',
 terminal_frame_with_id:'stop',
 page_too_large:'retry_smaller',
 event_too_large:'stop',
 event_count_exceeded:'stop',
 invalid_page:'stop',
 metric_not_declared:'stop',
 views_on_non_post:'stop',
 parent_layer_invalid:'stop',
 parent_topic_mismatch:'stop',
 record_mismatch:'stop',
 record_conflict:'stop',
 invalid_error_body:'stop',
 unknown_error_code:'stop',
 capability_violation:'stop',
 internal_metric_leaked:'stop',
 revoked_content_visible:'stop',
 unexpected_record:'stop',
 discussion_cursor_stalled:'stop',
 topic_mismatch:'stop',
 page_size_exceeded:'stop',
 nesting_invalid:'stop',
 unknown_metric:'stop',
 duplicate_record:'stop',
 outside_window:'stop',
 pagination_filter_mismatch:'request',
 restart_after_too_late:'stop'
};

const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const isId=value=>typeof value==='string'&&value.length>0;
const isTime=value=>Number.isSafeInteger(value)&&value>=0;
const isPositiveInt=value=>Number.isSafeInteger(value)&&value>=1;

function issue(code,path,message){return {code,path,message,severity:FAILURES[code]||'stop'};}
function outcome(errors,warnings=[]){return {ok:errors.length===0,errors,warnings};}
function warn(list,code,path,message){list.push({code,path,message,severity:'warn'});}
function check(errors,list){for(const item of list)errors.push(item);}

// Canonical form used for duplicate-content comparison: key order in JSON must
// not turn a re-delivery into a conflict.
export function stableStringify(value){
 if(Array.isArray(value))return '['+value.map(stableStringify).join(',')+']';
 if(value&&typeof value==='object'){
  return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stableStringify(value[key])).join(',')+'}';
 }
 return JSON.stringify(value);
}

// Cursors are opaque. Numeric suffixes with a shared prefix (the demo and the
// contract fixtures) are compared; anything else reports "unknown" so callers
// can skip ordering checks instead of guessing.
const CURSOR_PATTERN=/^(.*?)(\d+)$/;
export function compareCursor(left,right){
 if(left===right)return 0;
 if(typeof left!=='string'||typeof right!=='string')return null;
 const a=CURSOR_PATTERN.exec(left),b=CURSOR_PATTERN.exec(right);
 if(!a||!b||a[1]!==b[1])return null;
 const x=BigInt(a[2]),y=BigInt(b[2]);
 return x<y?-1:x>y?1:0;
}

export function createStreamState(){
 return {
  events:new Map(),
  cursors:new Map(),
  records:new Map(),
  topics:new Map(),
  lastCursor:null,
  // lastWatermark only tracks watermarks actually delivered in this session;
  // replaying history from an earlier cursor would otherwise report older
  // watermarks as a regression against the snapshot.
  lastWatermark:null,
  snapshotConfirmedThrough:null,
  // A snapshot fixes confirmedThrough, but replaying history before the live
  // subscription legitimately delivers events at or below it. Late ordinary
  // statistics are only a violation once a watermark was delivered (or the
  // ingestion coordinator marks the backfill complete).
  watermarkDelivered:false,
  lastCorrectionRevision:0
 };
}

// A snapshot fixes the directory revision and the last confirmed second, so a
// topic revision after the snapshot must not go back. The confirmed second is
// kept aside until the backfill finishes.
export function seedStateFromSnapshot(state,snapshot){
 if(!isObject(snapshot))return state;
 state.lastWatermark=null;
 state.snapshotConfirmedThrough=snapshot.confirmedThrough??null;
 state.watermarkDelivered=false;
 for(const topic of Array.isArray(snapshot.topics)?snapshot.topics:[]){
  if(isId(topic?.topicId)&&isPositiveInt(topic.revision))state.topics.set(topic.topicId,{revision:topic.revision});
 }
 return state;
}

// Called by the ingestion coordinator when the live subscription starts after a
// backfill: from then on ordinary statistics for confirmed seconds are late and
// watermarks may not fall below the snapshot.
export function markWatermarkDelivered(state){
 const snapshot=state.snapshotConfirmedThrough;
 if(snapshot!==null&&(state.lastWatermark===null||state.lastWatermark<snapshot))state.lastWatermark=snapshot;
 if(state.lastWatermark!==null)state.watermarkDelivered=true;
 return state;
}

function validateTopic(errors,warnings,topic,path){
 if(!isObject(topic)){errors.push(issue('invalid_response',path,'topic must be an object'));return;}
 if(!isId(topic.topicId))errors.push(issue('invalid_field',path+'.topicId','topicId must be a non-empty string'));
 if(!isId(topic.title))errors.push(issue('invalid_field',path+'.title','title must be a non-empty string'));
 if(!isId(topic.status))errors.push(issue('invalid_field',path+'.status','status must be a non-empty string'));
 if(!isTime(topic.bornAt))errors.push(issue('invalid_field',path+'.bornAt','bornAt must be a UTC millisecond integer'));
 if(!isPositiveInt(topic.revision))errors.push(issue('invalid_field',path+'.revision','revision must be a positive integer'));
 if(!Array.isArray(topic.viewpoints)){
  errors.push(issue('invalid_field',path+'.viewpoints','viewpoints must be an array'));
 }else{
  const ids=new Set();
  topic.viewpoints.forEach((viewpoint,index)=>{
   const at=path+'.viewpoints['+index+']';
   if(!isObject(viewpoint)){errors.push(issue('invalid_field',at,'viewpoint must be an object'));return;}
   if(!isId(viewpoint.id))errors.push(issue('invalid_field',at+'.id','viewpoint id must be a non-empty string'));
   else if(ids.has(viewpoint.id))errors.push(issue('invalid_field',at+'.id','duplicate viewpoint id '+viewpoint.id));
   else ids.add(viewpoint.id);
   if(!isId(viewpoint.label))errors.push(issue('invalid_field',at+'.label','viewpoint label must be a non-empty string'));
  });
 }
 if(!isObject(topic.emotionTaxonomy)){
  errors.push(issue('invalid_field',path+'.emotionTaxonomy','emotionTaxonomy must be an object'));
 }else{
  if(!isId(topic.emotionTaxonomy.id))errors.push(issue('invalid_field',path+'.emotionTaxonomy.id','taxonomy id must be a non-empty string'));
  const version=topic.emotionTaxonomy.version;
  if(!(isId(version)||(Number.isSafeInteger(version)&&version>=0)))errors.push(issue('invalid_field',path+'.emotionTaxonomy.version','taxonomy version must be a non-empty string or a non-negative integer'));
  if(topic.emotionTaxonomy.labels!==undefined){
   if(!isObject(topic.emotionTaxonomy.labels))errors.push(issue('invalid_field',path+'.emotionTaxonomy.labels','labels must be an object'));
   else for(const [id,label] of Object.entries(topic.emotionTaxonomy.labels)){
    if(!isId(label))errors.push(issue('invalid_field',path+'.emotionTaxonomy.labels.'+id,'label must be a non-empty string'));
   }
  }
 }
 if(topic.description!==undefined&&typeof topic.description!=='string')errors.push(issue('invalid_field',path+'.description','description must be a string'));
 if(topic.tags!==undefined){
  if(!Array.isArray(topic.tags)||topic.tags.some(tag=>typeof tag!=='string'))errors.push(issue('invalid_field',path+'.tags','tags must be an array of strings'));
 }
 if(topic.milestones!==undefined){
  if(!Array.isArray(topic.milestones))errors.push(issue('invalid_field',path+'.milestones','milestones must be an array'));
  else{
   const ids=new Set();
   topic.milestones.forEach((event,index)=>{
    const at=path+'.milestones['+index+']';
    if(!isObject(event)||!isId(event.id)||!isId(event.title)||!isId(event.kind)||typeof event.body!=='string'||!isTime(event.time)){
     errors.push(issue('invalid_field',at,'milestone requires id, title, kind, body and UTC millisecond time'));
     return;
    }
    if(ids.has(event.id))errors.push(issue('invalid_field',at+'.id','duplicate milestone id'));
    ids.add(event.id);
   });
  }
 }
 if(topic.closedAt!==undefined){
  if(!isTime(topic.closedAt))errors.push(issue('invalid_field',path+'.closedAt','closedAt must be a UTC millisecond integer'));
  else if(isTime(topic.bornAt)&&topic.closedAt<topic.bornAt)warn(warnings,'invalid_field',path+'.closedAt','closedAt precedes bornAt');
 }
}

export function validateSnapshot(value,ctx={}){
 const errors=[],warnings=[];
 if(!isObject(value))return outcome([issue('invalid_response','$','snapshot must be an object')]);
 if(value.contractVersion!==CONTRACT_VERSION)errors.push(issue('contract_version_unsupported','$.contractVersion','expected contractVersion '+CONTRACT_VERSION));
 if(!isId(value.sourceId))errors.push(issue('invalid_field','$.sourceId','sourceId must be a non-empty string'));
 if(!isId(value.streamId))errors.push(issue('invalid_field','$.streamId','streamId must be a non-empty string'));
 if(!isId(value.cursor))errors.push(issue('invalid_field','$.cursor','cursor must be a non-empty string'));
 if(value.confirmedThrough!==null&&!isTime(value.confirmedThrough))errors.push(issue('invalid_field','$.confirmedThrough','confirmedThrough must be null or a UTC millisecond integer'));
 if(value.simulatedAt!==undefined&&!isTime(value.simulatedAt))errors.push(issue('invalid_field','$.simulatedAt','simulatedAt must be a UTC millisecond integer'));
 if(ctx.expectSourceId!==undefined&&value.sourceId!==ctx.expectSourceId)errors.push(issue('source_mismatch','$.sourceId','snapshot source '+value.sourceId+' does not match '+ctx.expectSourceId));
 if(ctx.expectStreamId!==undefined&&value.streamId!==ctx.expectStreamId)errors.push(issue('stream_changed','$.streamId','snapshot stream '+value.streamId+' does not match '+ctx.expectStreamId));
 if(!isObject(value.recovery)){
  if(ctx.requireReplay!==false||value.recovery!==undefined)errors.push(issue('invalid_field','$.recovery','recovery must be an object'));
 }else{
  const recovery=value.recovery;
  if(recovery.earliestAfter!==null&&!isId(recovery.earliestAfter))errors.push(issue('invalid_field','$.recovery.earliestAfter','earliestAfter must be null or a non-empty string'));
  if(recovery.earliestEventTime!==null&&!isTime(recovery.earliestEventTime))errors.push(issue('invalid_field','$.recovery.earliestEventTime','earliestEventTime must be null or a UTC millisecond integer'));
  if((recovery.earliestAfter===null)!==(recovery.earliestEventTime===null)){
   errors.push(issue('invalid_field','$.recovery','earliestAfter and earliestEventTime must both be set or both be null'));
  }
  if(typeof recovery.originComplete!=='boolean')errors.push(issue('invalid_field','$.recovery.originComplete','originComplete must be a boolean'));
  if(!isId(recovery.restartAfter))errors.push(issue('invalid_field','$.recovery.restartAfter','restartAfter must be a non-empty string'));
 }
 if(!isObject(value.capabilities)){
  errors.push(issue('invalid_field','$.capabilities','capabilities must be an object'));
 }else{
  const metrics=value.capabilities.metrics;
  if(!Array.isArray(metrics))errors.push(issue('invalid_field','$.capabilities.metrics','metrics must be an array'));
  else{
   const seen=new Set();
   metrics.forEach((metric,index)=>{
    if(!METRICS.includes(metric))warn(warnings,'capability_violation','$.capabilities.metrics['+index+']','unknown capability '+metric+' is ignored');
    if(seen.has(metric))errors.push(issue('invalid_field','$.capabilities.metrics['+index+']','duplicate capability '+metric));
    seen.add(metric);
   });
  }
  if(typeof value.capabilities.discussion!=='boolean')errors.push(issue('invalid_field','$.capabilities.discussion','discussion must be a boolean'));
 }
 if(!Array.isArray(value.topics)){
  errors.push(issue('invalid_field','$.topics','topics must be an array'));
 }else{
  const ids=new Set();
  value.topics.forEach((topic,index)=>{
   validateTopic(errors,warnings,topic,'$.topics['+index+']');
   if(isId(topic?.topicId)){
    if(ids.has(topic.topicId))errors.push(issue('invalid_field','$.topics['+index+'].topicId','duplicate topic id '+topic.topicId));
    ids.add(topic.topicId);
   }
  });
 }
 return outcome(errors,warnings);
}

function checkTag(errors,path,value,field){
 if(value!==null&&!isId(value))errors.push(issue('invalid_field',path,field+' must be null or a non-empty string'));
}
function checkCapability(errors,ctx,metric,path){
 const declared=ctx.capabilities?.metrics;
 if(!Array.isArray(declared)||declared.includes(metric))return;
 errors.push(issue('metric_not_declared',path,'metric '+metric+' is not declared in capabilities.metrics'));
}
function checkParent(errors,data,state,path){
 if(!state?.records||!isId(data.parentId))return;
 const parent=state.records.get(data.parentId);
 if(!parent||parent.layer===null)return;
 const expected=data.layer==='comment'?'post':'comment';
 if(parent.layer!==expected)errors.push(issue('parent_layer_invalid',path+'.parentId','a '+data.layer+' must hang under a '+expected));
 if(parent.topicId!==data.topicId)errors.push(issue('parent_topic_mismatch',path+'.parentId','parent belongs to '+parent.topicId));
}

function validateEventData(errors,warnings,event,ctx){
 const data=event.data,path='$.data';
 if(!isObject(data)){errors.push(issue('invalid_field',path,'data must be an object'));return;}
 if(event.type==='topic.upsert')return validateTopic(errors,warnings,data,path);
 if(event.type==='record.published'){
  if(!isId(data.topicId))errors.push(issue('invalid_field',path+'.topicId','topicId must be a non-empty string'));
  if(!isId(data.recordId))errors.push(issue('invalid_field',path+'.recordId','recordId must be a non-empty string'));
  if(!LAYERS.includes(data.layer))errors.push(issue('invalid_field',path+'.layer','layer must be one of '+LAYERS.join(', ')));
  else if(data.layer==='post'){
   if(data.parentId!==null)errors.push(issue('invalid_field',path+'.parentId','a post must have parentId null'));
  }else if(!isId(data.parentId))errors.push(issue('invalid_field',path+'.parentId','a '+data.layer+' must have a parentId'));
  checkTag(errors,path+'.viewpointId',data.viewpointId,'viewpointId');
  checkTag(errors,path+'.emotionId',data.emotionId,'emotionId');
  checkParent(errors,data,ctx.state,path);
  return;
 }
 if(event.type==='interaction.delta'){
  if(!isId(data.topicId))errors.push(issue('invalid_field',path+'.topicId','topicId must be a non-empty string'));
  if(!isId(data.recordId))errors.push(issue('invalid_field',path+'.recordId','recordId must be a non-empty string'));
  if(!LAYERS.includes(data.layer))errors.push(issue('invalid_field',path+'.layer','layer must be one of '+LAYERS.join(', ')));
  checkTag(errors,path+'.viewpointId',data.viewpointId,'viewpointId');
  checkTag(errors,path+'.emotionId',data.emotionId,'emotionId');
  if(!METRICS.includes(data.metric))errors.push(issue('invalid_field',path+'.metric','metric must be one of '+METRICS.join(', ')));
  else checkCapability(errors,ctx,data.metric,path+'.metric');
  if(!isPositiveInt(data.delta))errors.push(issue('invalid_field',path+'.delta','delta must be a positive integer'));
  if(data.metric==='views'&&data.layer!=='post')errors.push(issue('views_on_non_post',path+'.metric','views only count for posts'));
  const record=ctx.state?.records?.get(data.recordId);
  if(record){
   if(record.layer!==null&&record.layer!==data.layer)errors.push(issue('record_mismatch',path+'.layer','record '+data.recordId+' is a '+record.layer));
   if(record.topicId&&record.topicId!==data.topicId)errors.push(issue('record_mismatch',path+'.topicId','record '+data.recordId+' belongs to '+record.topicId));
   if(record.viewpointId!==undefined&&(record.viewpointId??null)!==(data.viewpointId??null))warn(warnings,'pagination_filter_mismatch',path+'.viewpointId','interaction attribution differs from the publication');
   if(record.emotionId!==undefined&&(record.emotionId??null)!==(data.emotionId??null))warn(warnings,'pagination_filter_mismatch',path+'.emotionId','interaction attribution differs from the publication');
  }
  return;
 }
 if(event.type==='record.visibility'){
  if(!isId(data.topicId))errors.push(issue('invalid_field',path+'.topicId','topicId must be a non-empty string'));
  if(!isId(data.recordId))errors.push(issue('invalid_field',path+'.recordId','recordId must be a non-empty string'));
  if(!isPositiveInt(data.contentRevision))errors.push(issue('invalid_field',path+'.contentRevision','contentRevision must be a positive integer'));
  if(!VISIBILITIES.includes(data.visibility))errors.push(issue('invalid_field',path+'.visibility','visibility must be one of '+VISIBILITIES.join(', ')));
  const record=ctx.state?.records?.get(data.recordId);
  if(record&&Number.isSafeInteger(record.contentRevision)&&isPositiveInt(data.contentRevision)&&data.contentRevision<=record.contentRevision){
   errors.push(issue('content_revision_regressed',path+'.contentRevision','contentRevision '+data.contentRevision+' is not newer than '+record.contentRevision));
  }
  if(record&&record.topicId&&data.topicId&&record.topicId!==data.topicId)errors.push(issue('record_mismatch',path+'.topicId','record '+data.recordId+' belongs to '+record.topicId));
  return;
 }
 if(event.type==='metric.corrected'){
  if(!isPositiveInt(data.revision))errors.push(issue('invalid_field',path+'.revision','revision must be a positive integer'));
  if(data.originalEventId!==undefined&&!isId(data.originalEventId))errors.push(issue('invalid_field',path+'.originalEventId','originalEventId must be a non-empty string'));
  if(!Array.isArray(data.changes)||data.changes.length===0){
   errors.push(issue('invalid_field',path+'.changes','changes must be a non-empty array'));
   return;
  }
  data.changes.forEach((change,index)=>{
   const at=path+'.changes['+index+']';
   if(!isObject(change)){errors.push(issue('invalid_field',at,'change must be an object'));return;}
   if(!isTime(change.effectiveAt))errors.push(issue('invalid_field',at+'.effectiveAt','effectiveAt must be a UTC millisecond integer'));
   if(!isId(change.topicId))errors.push(issue('invalid_field',at+'.topicId','topicId must be a non-empty string'));
   if(!LAYERS.includes(change.layer))errors.push(issue('invalid_field',at+'.layer','layer must be one of '+LAYERS.join(', ')));
   checkTag(errors,at+'.viewpointId',change.viewpointId,'viewpointId');
   checkTag(errors,at+'.emotionId',change.emotionId,'emotionId');
   if(!CORRECTABLE_METRICS.includes(change.metric))errors.push(issue('invalid_field',at+'.metric','metric must be one of '+CORRECTABLE_METRICS.join(', ')));
   if(!Number.isSafeInteger(change.delta))errors.push(issue('invalid_field',at+'.delta','delta must be a signed integer'));
   else if(change.delta===0)warn(warnings,'invalid_field',at+'.delta','a zero correction has no effect');
   if(change.metric==='views'&&change.layer!=='post')errors.push(issue('views_on_non_post',at+'.metric','views only count for posts'));
  });
  return;
 }
 if(event.type==='stream.watermark'){
  if(!isTime(data.confirmedThrough))errors.push(issue('invalid_field',path+'.confirmedThrough','confirmedThrough must be a UTC millisecond integer'));
  return;
 }
}

function validateEventIdentity(errors,warnings,value,ctx){
 if(!isObject(ctx.state))return false;
 const state=ctx.state;
 if(isId(value.eventId)&&state.events.has(value.eventId)){
  const fingerprint=state.events.get(value.eventId);
  if(fingerprint!==stableStringify(value))errors.push(issue('event_id_conflict','$.eventId','event '+value.eventId+' was delivered with different content'));
  else return true;
 }
 if(isId(value.cursor)&&state.cursors.has(value.cursor)){
  const owner=state.cursors.get(value.cursor);
  if(owner!==value.eventId)errors.push(issue('cursor_conflict','$.cursor','cursor '+value.cursor+' already belongs to '+owner));
 }
 if(state.lastCursor!==null&&isId(value.cursor)){
  const order=compareCursor(state.lastCursor,value.cursor);
  if(order===null)warn(warnings,'cursor_regressed','$.cursor','cursor order is unknown; replay progress cannot be checked');
  else if(order>0)errors.push(issue('cursor_regressed','$.cursor','cursor '+value.cursor+' is behind '+state.lastCursor));
 }
 return false;
}

export function validateEvent(value,ctx={}){
 const errors=[],warnings=[];
 if(!isObject(value))return outcome([issue('invalid_response','$','event must be an object')]);
 if(value.contractVersion!==CONTRACT_VERSION)errors.push(issue('contract_version_unsupported','$.contractVersion','expected contractVersion '+CONTRACT_VERSION));
 for(const field of ['sourceId','streamId','cursor','eventId']){
  if(!isId(value[field]))errors.push(issue('invalid_field','$.'+field,field+' must be a non-empty string'));
 }
 if(value.sourceId!==undefined&&ctx.sourceId!==undefined&&value.sourceId!==ctx.sourceId)errors.push(issue('source_mismatch','$.sourceId','event source '+value.sourceId+' does not match '+ctx.sourceId));
 if(value.streamId!==undefined&&ctx.streamId!==undefined&&value.streamId!==ctx.streamId)errors.push(issue('stream_changed','$.streamId','event stream '+value.streamId+' does not match '+ctx.streamId));
 if(!isTime(value.occurredAt))errors.push(issue('invalid_field','$.occurredAt','occurredAt must be a UTC millisecond integer'));
 if(!isTime(value.publishedAt))errors.push(issue('invalid_field','$.publishedAt','publishedAt must be a UTC millisecond integer'));
 else if(isTime(value.occurredAt)&&value.publishedAt<value.occurredAt)warn(warnings,'invalid_field','$.publishedAt','publishedAt precedes occurredAt');
 if(!EVENT_TYPES.includes(value.type))errors.push(issue('unknown_event_type','$.type','unknown event type '+value.type));
 else validateEventData(errors,warnings,value,ctx);
 const duplicate=validateEventIdentity(errors,warnings,value,ctx);
 if(duplicate&&errors.length===0)return {ok:true,duplicate:true,errors:[],warnings:[]};
 if(ctx.state?.watermarkDelivered&&IS_STATISTICAL.has(value.type)&&ctx.state.lastWatermark!==null&&isTime(value.occurredAt)&&value.occurredAt<=ctx.state.lastWatermark){
  errors.push(issue('late_event_after_watermark','$.occurredAt','ordinary statistics for '+value.occurredAt+' arrived after watermark '+ctx.state.lastWatermark+'; use metric.corrected'));
 }
 if(ctx.state&&value.type==='stream.watermark'&&isTime(value.data?.confirmedThrough)){
  const last=ctx.state.lastWatermark;
  if(last!==null&&value.data.confirmedThrough<last)errors.push(issue('watermark_regressed','$.data.confirmedThrough','watermark '+value.data.confirmedThrough+' is behind '+last));
 }
 if(ctx.state&&value.type==='topic.upsert'&&isId(value.data?.topicId)&&isPositiveInt(value.data?.revision)){
  const known=ctx.state.topics.get(value.data.topicId);
  if(known&&value.data.revision<=known.revision)errors.push(issue('topic_revision_regressed','$.data.revision','revision '+value.data.revision+' is not newer than '+known.revision));
 }
 if(ctx.state&&value.type==='metric.corrected'&&isPositiveInt(value.data?.revision)){
  if(value.data.revision<=ctx.state.lastCorrectionRevision)errors.push(issue('correction_revision_regressed','$.data.revision','correction revision '+value.data.revision+' is not newer than '+ctx.state.lastCorrectionRevision));
 }
 if(ctx.state&&value.type==='record.published'&&isId(value.data?.recordId)){
  const existing=ctx.state.records.get(value.data.recordId);
  if(existing&&existing.layer!==null&&(existing.layer!==value.data.layer||existing.topicId!==value.data.topicId)){
   errors.push(issue('record_conflict','$.data.recordId','record '+value.data.recordId+' was already published as '+existing.layer+' in '+existing.topicId));
  }else if(existing&&existing.layer===value.data.layer&&existing.topicId===value.data.topicId){
   warn(warnings,'record_conflict','$.data.recordId','record '+value.data.recordId+' was published twice');
  }
 }
 return outcome(errors,warnings);
}

const IS_STATISTICAL=new Set(['record.published','interaction.delta']);

export function applyEvent(state,event){
 const fingerprint=stableStringify(event);
 if(state.events.has(event.eventId))return {duplicate:true,conflict:state.events.get(event.eventId)!==fingerprint};
 state.events.set(event.eventId,fingerprint);
 state.cursors.set(event.cursor,event.eventId);
 state.lastCursor=event.cursor;
 const data=isObject(event.data)?event.data:{};
 if(event.type==='topic.upsert'&&isId(data.topicId)&&isPositiveInt(data.revision))state.topics.set(data.topicId,{revision:data.revision});
 if(event.type==='record.published'&&isId(data.recordId)){
  const existing=state.records.get(data.recordId);
  state.records.set(data.recordId,{
   topicId:data.topicId,
   layer:data.layer,
   parentId:data.parentId,
   viewpointId:data.viewpointId??null,
   emotionId:data.emotionId??null,
   contentRevision:existing?.contentRevision??0,
   visibility:existing?.visibility??'public'
  });
 }
 if(event.type==='record.visibility'&&isId(data.recordId)){
  const existing=state.records.get(data.recordId)??{topicId:data.topicId,layer:null,parentId:null,viewpointId:null,emotionId:null,contentRevision:0,visibility:'public'};
  existing.topicId=existing.topicId??data.topicId;
  existing.contentRevision=isPositiveInt(data.contentRevision)?data.contentRevision:existing.contentRevision;
  existing.visibility=VISIBILITIES.includes(data.visibility)?data.visibility:existing.visibility;
  state.records.set(data.recordId,existing);
 }
 if(event.type==='metric.corrected'&&isPositiveInt(data.revision))state.lastCorrectionRevision=Math.max(state.lastCorrectionRevision,data.revision);
 if(event.type==='stream.watermark'&&isTime(data.confirmedThrough)){
  state.lastWatermark=Math.max(state.lastWatermark??data.confirmedThrough,data.confirmedThrough);
  state.watermarkDelivered=true;
 }
 return {duplicate:false};
}

export function validateEventBatch(events,ctx={}){
 if(!Array.isArray(events))return outcome([issue('invalid_response','$','events must be an array')]);
 const state=ctx.state??createStreamState();
 const errors=[],warnings=[],duplicates=[],applied=[];
 events.forEach((event,index)=>{
  const one=validateEvent(event,{...ctx,state});
  for(const item of one.errors)errors.push({...item,path:'['+index+']'+(item.path==='$'?'':item.path.slice(1))});
  for(const item of one.warnings)warnings.push({...item,path:'['+index+']'+(item.path==='$'?'':item.path.slice(1))});
  if(one.ok){
   const {duplicate}=applyEvent(state,event);
   if(duplicate)duplicates.push(event.eventId);
   else applied.push(event.eventId);
  }
 });
 return {...outcome(errors,warnings),duplicates,applied};
}

const utf8=new TextEncoder();
export function utf8Bytes(text){return utf8.encode(text).length;}

export function validateReplayPage(value,ctx={}){
 const errors=[],warnings=[];
 if(!isObject(value))return outcome([issue('invalid_response','$','replay page must be an object')]);
 if(value.contractVersion!==CONTRACT_VERSION)errors.push(issue('contract_version_unsupported','$.contractVersion','expected contractVersion '+CONTRACT_VERSION));
 if(!isId(value.sourceId))errors.push(issue('invalid_field','$.sourceId','sourceId must be a non-empty string'));
 if(!isId(value.streamId))errors.push(issue('invalid_field','$.streamId','streamId must be a non-empty string'));
 if(ctx.sourceId!==undefined&&value.sourceId!==ctx.sourceId)errors.push(issue('source_mismatch','$.sourceId','page source '+value.sourceId+' does not match '+ctx.sourceId));
 if(ctx.streamId!==undefined&&value.streamId!==ctx.streamId)errors.push(issue('stream_changed','$.streamId','page stream '+value.streamId+' does not match '+ctx.streamId));
 if(!isId(value.nextCursor))errors.push(issue('invalid_field','$.nextCursor','nextCursor must be a non-empty string'));
 if(typeof value.done!=='boolean')errors.push(issue('invalid_field','$.done','done must be a boolean'));
 if(!Array.isArray(value.events))errors.push(issue('invalid_field','$.events','events must be an array'));
 if(!Array.isArray(value.events))return outcome(errors,warnings);

 // Page-size checks come before validation: a page that is too large must be
 // retried with a smaller limit without applying any of its events. A single
 // event over the cap is a source contract error instead.
 const maxBytes=ctx.maxBytes??LIMITS.replayBytes;
 const oversized=[];
 for(let index=0;index<value.events.length;index++){
  const size=ctx.eventBytes?.[index]??utf8Bytes(JSON.stringify(value.events[index]));
  if(size>maxBytes)oversized.push({index,size});
 }
 if(oversized.length){
  for(const item of oversized)errors.push(issue('event_too_large','$.events['+item.index+']','a single event is '+item.size+' bytes'));
  return {...outcome(errors,warnings),duplicates:[],applied:[]};
 }
 const bytes=ctx.bytes??utf8Bytes(JSON.stringify(value));
 if(bytes>maxBytes){
  errors.push(issue('page_too_large','$','page is '+bytes+' bytes; retry with a smaller limit'));
  return {...outcome(errors,warnings),duplicates:[],applied:[],bytes};
 }

 const batch=validateEventBatch(value.events,{...ctx,state:ctx.state??createStreamState()});
 check(errors,batch.errors);
 for(const item of batch.warnings)warnings.push(item);

 const after=ctx.after,until=ctx.until;
 let unknownOrderReported=false;
 value.events.forEach((event,index)=>{
  if(!isId(event?.cursor))return;
  const at='$.events['+index+'].cursor';
  if(isId(until)){
   const order=compareCursor(event.cursor,until);
   if(order===null){
    if(!unknownOrderReported)warn(warnings,'invalid_page',at,'cursor order is unknown; page bounds cannot be checked');
    unknownOrderReported=true;
   }else if(order>0)errors.push(issue('invalid_page',at,'event '+event.cursor+' is beyond until '+until));
  }
  if(isId(after)){
   const order=compareCursor(event.cursor,after);
   if(order!==null&&order<=0)errors.push(issue('invalid_page',at,'event '+event.cursor+' is not after '+after));
  }
 });
 if(isId(after)&&isId(until)&&isId(value.nextCursor)){
  if(after===until){
   if(!value.done||value.events.length>0||value.nextCursor!==until)errors.push(issue('invalid_page','$','after=until must return an empty terminal page'));
  }else if(value.done){
   if(value.nextCursor!==until)errors.push(issue('invalid_page','$.nextCursor','a terminal page must end at until '+until));
  }else{
   if(value.events.length===0)errors.push(issue('cursor_stalled','$.events','a non-terminal page must include at least one event'));
   const order=compareCursor(value.nextCursor,after);
   if(value.nextCursor===after||order===0)errors.push(issue('cursor_stalled','$.nextCursor','nextCursor does not advance past '+after));
   else if(order!==null&&order<0)errors.push(issue('cursor_regressed','$.nextCursor','nextCursor '+value.nextCursor+' is behind '+after));
   const bound=compareCursor(value.nextCursor,until);
   if(bound!==null&&bound>0)errors.push(issue('invalid_page','$.nextCursor','nextCursor '+value.nextCursor+' is beyond until '+until));
   if(value.events.length>0&&value.events[value.events.length-1].cursor!==value.nextCursor){
    errors.push(issue('invalid_page','$.nextCursor','nextCursor must equal the cursor of the last event in the page'));
   }
  }
 }
 if(ctx.limit!==undefined&&value.events.length>ctx.limit)errors.push(issue('event_count_exceeded','$.events','page holds '+value.events.length+' events for limit '+ctx.limit));
 if(value.events.length>LIMITS.replayEvents)errors.push(issue('event_count_exceeded','$.events','page exceeds the first-version page size'));
 return {...outcome(errors,warnings),duplicates:batch.duplicates,applied:batch.applied,bytes};
}

export function validateRestartPoint(snapshot,events){
 const errors=[],warnings=[];
 const restart=snapshot?.recovery?.restartAfter;
 if(!isId(restart))return outcome([issue('invalid_field','$.recovery.restartAfter','restartAfter must be a non-empty string')]);
 const confirmed=snapshot.confirmedThrough;
 let reported=false;
 for(const event of events??[]){
  if(!isObject(event)||!isId(event.cursor))continue;
  if(confirmed!==null&&Number.isSafeInteger(confirmed)&&isTime(event.occurredAt)&&event.occurredAt<=confirmed)continue;
  const order=compareCursor(restart,event.cursor);
  if(order===null){
   if(!reported)warn(warnings,'invalid_page','$.recovery.restartAfter','cursor order is unknown; restart position cannot be checked');
   reported=true;
   continue;
  }
  if(order>=0)errors.push(issue('restart_after_too_late','$.recovery.restartAfter','restartAfter '+restart+' is not before pending event '+event.cursor));
 }
 return outcome(errors,warnings);
}

export function validateReplayQuery(query={}){
 const errors=[];
 if(!isId(query.after))errors.push(issue('invalid_request','$.after','after must be a non-empty cursor'));
 if(!isId(query.until))errors.push(issue('invalid_request','$.until','until must be a non-empty cursor'));
 const limit=query.limit===undefined?LIMITS.replayEvents:Number(query.limit);
 if(!Number.isSafeInteger(limit)||limit<1||limit>LIMITS.replayEvents)errors.push(issue('invalid_request','$.limit','limit must be an integer from 1 to '+LIMITS.replayEvents));
 return {...outcome(errors),params:{after:query.after,until:query.until,limit}};
}

export function validateSseQuery({after,lastEventId}={}){
 const errors=[];
 if(after!==undefined&&after!==null&&!isId(after))errors.push(issue('invalid_request','$.after','after must be a non-empty cursor'));
 if(lastEventId!==undefined&&lastEventId!==null&&!isId(lastEventId))errors.push(issue('invalid_request','$.lastEventId','Last-Event-ID must be a non-empty cursor'));
 if(after!=null&&lastEventId!=null&&after!==lastEventId)errors.push(issue('invalid_request','$','after and Last-Event-ID must agree'));
 if(after==null&&lastEventId==null)errors.push(issue('invalid_request','$','after or Last-Event-ID is required'));
 return {...outcome(errors),params:{after:after??lastEventId??null}};
}

function validateDiscussionRecord(errors,warnings,record,path,ctx,expected){
 if(!isObject(record)){errors.push(issue('invalid_response',path,'record must be an object'));return;}
 const recordId=record.recordId;
 if(!isId(recordId))errors.push(issue('invalid_field',path+'.recordId','recordId must be a non-empty string'));
 if(record.layer!==expected.layer)errors.push(issue('invalid_field',path+'.layer','expected layer '+expected.layer));
 if(expected.parentId===null){if(record.parentId!==null)errors.push(issue('invalid_field',path+'.parentId','a top-level post must have parentId null'));}
 else if(record.parentId!==expected.parentId)errors.push(issue('invalid_field',path+'.parentId','expected parentId '+expected.parentId));
 if(!isTime(record.occurredAt))errors.push(issue('invalid_field',path+'.occurredAt','occurredAt must be a UTC millisecond integer'));
 checkTag(errors,path+'.viewpointId',record.viewpointId,'viewpointId');
 checkTag(errors,path+'.emotionId',record.emotionId,'emotionId');
 if(typeof record.text!=='string')errors.push(issue('invalid_field',path+'.text','text must be a string'));
 else if(record.text.length===0)warn(warnings,'invalid_field',path+'.text','empty public text');
 if(!isPositiveInt(record.contentRevision))errors.push(issue('invalid_field',path+'.contentRevision','contentRevision must be a positive integer'));
 if(isId(recordId)){
  if(ctx.seen.has(recordId))errors.push(issue('duplicate_record',path+'.recordId','record '+recordId+' appears twice in one page'));
  ctx.seen.add(recordId);
  if(ctx.allowedRecordIds&&!ctx.allowedRecordIds.has(recordId))errors.push(issue('unexpected_record',path+'.recordId','record '+recordId+' is not in the allowed fixture set'));
  if(ctx.revokedRecordIds?.has(recordId))errors.push(issue('revoked_content_visible',path+'.recordId','record '+recordId+' was revoked but is still public'));
 }
 if(record.metrics!==undefined){
  if(!isObject(record.metrics))errors.push(issue('invalid_field',path+'.metrics','metrics must be an object'));
  else for(const [key,value] of Object.entries(record.metrics)){
   if(INTERNAL_METRICS.includes(key))errors.push(issue('internal_metric_leaked',path+'.metrics.'+key,key+' is an internal metric and must not be exposed'));
   else if(key==='views'&&expected.layer!=='post')errors.push(issue('internal_metric_leaked',path+'.metrics.views','comment and reply views are not public'));
   else if(!PUBLIC_METRICS[expected.layer].includes(key))errors.push(issue('unknown_metric',path+'.metrics.'+key,key+' is not public for a '+expected.layer));
   else if(typeof value!=='number'||!Number.isFinite(value)||value<0)errors.push(issue('invalid_field',path+'.metrics.'+key,'metric values must be non-negative numbers'));
  }
 }
 closeDiscussionChildren(errors,warnings,record,path,ctx,expected.layer,'comments','comment');
 closeDiscussionChildren(errors,warnings,record,path,ctx,expected.layer,'replies','reply');
}

function closeDiscussionChildren(errors,warnings,record,path,ctx,layer,field,childLayer){
 if(record[field]===undefined)return;
 if(layer!==(childLayer==='comment'?'post':'comment')||!Array.isArray(record[field])){
  errors.push(issue('nesting_invalid',path+'.'+field,field+' must be an array on a '+(childLayer==='comment'?'post':'comment')));
  return;
 }
 record[field].forEach((child,index)=>{
  validateDiscussionRecord(errors,warnings,child,path+'.'+field+'['+index+']',ctx,{layer:childLayer,parentId:record.recordId});
 });
}

export function validateDiscussion(value,ctx={}){
 const errors=[],warnings=[];
 if(!isObject(value))return outcome([issue('invalid_response','$','discussion response must be an object')]);
 if(!isId(value.topicId))errors.push(issue('invalid_field','$.topicId','topicId must be a non-empty string'));
 if(ctx.topicId!==undefined&&value.topicId!==ctx.topicId)errors.push(issue('topic_mismatch','$.topicId','response is for '+value.topicId));
 if(!Array.isArray(value.posts))errors.push(issue('invalid_field','$.posts','posts must be an array'));
 if(value.nextCursor!==undefined&&value.nextCursor!==null&&!isId(value.nextCursor))errors.push(issue('invalid_field','$.nextCursor','nextCursor must be null or a non-empty string'));
 if(value.totalPosts!==undefined&&(!Number.isSafeInteger(value.totalPosts)||value.totalPosts<0))errors.push(issue('invalid_field','$.totalPosts','totalPosts must be a non-negative integer'));
 if(!Array.isArray(value.posts))return outcome(errors,warnings);
 const limit=ctx.limit??LIMITS.discussionPage;
 if(value.posts.length>limit)errors.push(issue('page_size_exceeded','$.posts','page holds '+value.posts.length+' posts for limit '+limit));
 if(value.posts.length>LIMITS.discussionPageMax)errors.push(issue('page_size_exceeded','$.posts','page exceeds the first-version discussion page size'));
 if(!value.posts.length&&value.nextCursor!=null)errors.push(issue('discussion_cursor_stalled','$.nextCursor','an empty page must not return another cursor'));
 if(ctx.cursor!==undefined&&value.nextCursor===ctx.cursor)errors.push(issue('discussion_cursor_stalled','$.nextCursor','nextCursor does not advance'));
 if(Number.isSafeInteger(value.totalPosts)&&value.totalPosts<value.posts.length)errors.push(issue('invalid_field','$.totalPosts','totalPosts is smaller than the page'));
 const seen=new Set();
 const shared={seen,allowedRecordIds:ctx.allowedRecordIds?new Set(ctx.allowedRecordIds):null,revokedRecordIds:ctx.revokedRecordIds?new Set(ctx.revokedRecordIds):null};
 value.posts.forEach((post,index)=>{
  validateDiscussionRecord(errors,warnings,post,'$.posts['+index+']',shared,{layer:'post',parentId:null});
  if(isTime(ctx.from)&&isTime(ctx.to)&&isTime(post?.occurredAt)&&(post.occurredAt<ctx.from||post.occurredAt>ctx.to)){
   warn(warnings,'outside_window','$.posts['+index+'].occurredAt','top-level post is outside the window (allowed as an ancestor)');
  }
  if(ctx.viewpointId!==undefined&&(post?.viewpointId??null)!==ctx.viewpointId)warn(warnings,'pagination_filter_mismatch','$.posts['+index+'].viewpointId','top-level post does not match the viewpoint filter (allowed as an ancestor)');
  if(ctx.emotionId!==undefined&&(post?.emotionId??null)!==ctx.emotionId)warn(warnings,'pagination_filter_mismatch','$.posts['+index+'].emotionId','top-level post does not match the emotion filter (allowed as an ancestor)');
 });
 if(ctx.sort==='time'){
  for(let index=1;index<value.posts.length;index++){
   const previous=value.posts[index-1],current=value.posts[index];
   if(isTime(previous?.occurredAt)&&isTime(current?.occurredAt)&&current.occurredAt>previous.occurredAt){
    errors.push(issue('invalid_field','$.posts['+index+']','time pages must be newest first'));
   }
  }
 }
 if(value.posts.length<limit&&value.nextCursor!=null)warn(warnings,'discussion_cursor_stalled','$.nextCursor','a short page usually ends the listing');
 return {...outcome(errors,warnings),count:seen.size};
}

export function validateDiscussionQuery(query={}){
 const errors=[];
 if(!isTime(query.from))errors.push(issue('invalid_request','$.from','from must be a UTC millisecond integer'));
 if(!isTime(query.to))errors.push(issue('invalid_request','$.to','to must be a UTC millisecond integer'));
 if(isTime(query.from)&&isTime(query.to)&&query.from>query.to)errors.push(issue('invalid_request','$','from must not exceed to'));
 const sort=query.sort??'time';
 if(sort!=='time'&&sort!=='hot')errors.push(issue('invalid_request','$.sort','sort must be time or hot'));
 const limit=query.limit===undefined?LIMITS.discussionPage:Number(query.limit);
 if(!Number.isSafeInteger(limit)||limit<1||limit>LIMITS.discussionPageMax)errors.push(issue('invalid_request','$.limit','limit must be an integer from 1 to '+LIMITS.discussionPageMax));
 for(const field of ['cursor','viewpointId','emotionId']){
  if(query[field]!==undefined&&query[field]!==null&&!isId(query[field]))errors.push(issue('invalid_request','$.'+field,field+' must be a non-empty string'));
 }
 return {...outcome(errors),params:{from:query.from,to:query.to,sort,limit,cursor:query.cursor,viewpointId:query.viewpointId,emotionId:query.emotionId}};
}

export function validatePlatformError(body,ctx={}){
 const errors=[];
 if(!isObject(body))return outcome([issue('invalid_error_body','$','error body must be an object')]);
 const code=body.error;
 if(typeof code!=='string')errors.push(issue('invalid_error_body','$.error','error must be a string code'));
 else if(!PLATFORM_ERRORS[code])errors.push(issue('unknown_error_code','$.error','unknown platform error code '+code));
 else if(ctx.status!==undefined&&ctx.status!==PLATFORM_ERRORS[code].status)errors.push(issue('invalid_error_body','$','status '+ctx.status+' does not match '+code));
 if(body.message!==undefined&&typeof body.message!=='string')errors.push(issue('invalid_error_body','$.message','message must be a string'));
 if(code==='cursor_expired'){
  const recovery=isObject(body.recovery)?body.recovery:{};
  const fields={sourceId:body.sourceId??recovery.sourceId,streamId:body.streamId??recovery.streamId,earliestAfter:body.earliestAfter??recovery.earliestAfter,earliestEventTime:body.earliestEventTime??recovery.earliestEventTime};
  if(!isId(fields.sourceId))errors.push(issue('invalid_error_body','$.sourceId','cursor_expired must carry sourceId'));
  if(!isId(fields.streamId))errors.push(issue('invalid_error_body','$.streamId','cursor_expired must carry streamId'));
  if(!isId(fields.earliestAfter))errors.push(issue('invalid_error_body','$.earliestAfter','cursor_expired must carry earliestAfter'));
  if(!isTime(fields.earliestEventTime))errors.push(issue('invalid_error_body','$.earliestEventTime','cursor_expired must carry earliestEventTime'));
 }
 return outcome(errors);
}

export function validateSseFrame(frame,ctx={}){
 if(!isObject(frame))return outcome([issue('invalid_response','$','SSE frame must be an object')]);
 if(frame.heartbeat)return {ok:true,heartbeat:true,errors:[],warnings:[]};
 if(frame.event==='terminal'){
  const errors=[];
  if(frame.id!==null&&frame.id!==undefined&&frame.id!=='')errors.push(issue('terminal_frame_with_id','$id','a terminal frame must not carry a cursor id'));
  let body;
  try{body=JSON.parse(frame.data);}catch{errors.push(issue('invalid_json','$data','terminal frame data is not JSON'));}
  if(body!==undefined){
   const result=validatePlatformError(body,{terminal:true});
   check(errors,result.errors);
  }
  return outcome(errors);
 }
 if(frame.event!=='message')return outcome([issue('sse_unknown_frame','$event','unknown SSE event name '+(frame.event??''))]);
 const errors=[],warnings=[];
 if(!isId(frame.id))errors.push(issue('sse_id_missing','$id','SSE id must equal the event cursor'));
 let payload;
 try{payload=JSON.parse(frame.data);}catch{errors.push(issue('invalid_json','$data','event data is not JSON'));}
 if(payload!==undefined){
  const one=validateEvent(payload,ctx);
  check(errors,one.errors);
  for(const item of one.warnings)warnings.push(item);
  if(isId(frame.id)&&isObject(payload)&&payload.cursor!==frame.id)errors.push(issue('sse_id_mismatch','$id','SSE id '+frame.id+' does not match cursor '+payload.cursor));
  if(one.duplicate&&errors.length===0)return {ok:true,duplicate:true,errors:[],warnings,event:payload};
 }
 return {...outcome(errors,warnings),event:payload};
}

// Shared v1 fixtures: two topics, a directory
// update, three publication layers, interactions on both sides of a watermark,
// a late correction, a retraction, two stream generations, adjacent replay
// pages with a duplicate delivery, and the minimal numeric case quoted in
// V1-CONTRACT.md. Expected second-point values are for V1-02's calculator; this
// module only freezes the inputs and the expected outcomes.

import {LIMITS} from './contract.js';

export const SOURCE='demo';
export const DEMO_STREAM='demo-run-1';
export const NEXT_STREAM='demo-run-2';
// 2026-11-29T00:00:00Z, the fixed UTC start used by V1-CONTRACT.md.
export const T0=1795910400000;
const T=T0;
const MINUTE=60000;

export const DEMO_TOPICS=[
 {
  topicId:'transit',
  title:'夜间公交',
  status:'active',
  bornAt:T-60*MINUTE,
  revision:1,
  viewpoints:[{id:'increase',label:'增加班次'},{id:'reduce',label:'减少班次'}],
  emotionTaxonomy:{id:'dutir',version:'1'},
  tags:['交通','夜间']
 },
 {
  topicId:'housing',
  title:'租房价格',
  status:'active',
  bornAt:T-30*MINUTE,
  revision:1,
  viewpoints:[{id:'regulate',label:'加强监管'},{id:'supply',label:'增加供给'}],
  emotionTaxonomy:{id:'dutir',version:'1'}
 }
];

export function cursorFor(index,prefix='c-'){return prefix+String(index).padStart(3,'0');}
export function eventIdFor(index,prefix='e-'){return prefix+String(index).padStart(3,'0');}

export function buildEvent(index,occurredAt,type,data,options={}){
 const {sourceId=SOURCE,streamId=DEMO_STREAM,cursorPrefix='c-',eventIdPrefix='e-',publishedAt=occurredAt+120}=options;
 return {
  contractVersion:1,
  sourceId,
  streamId,
  cursor:cursorFor(index,cursorPrefix),
  eventId:eventIdFor(index,eventIdPrefix),
  occurredAt,
  publishedAt,
  type,
  data
 };
}

export const DEMO_SNAPSHOT={
 contractVersion:1,
 sourceId:SOURCE,
 streamId:DEMO_STREAM,
 cursor:'c-000',
 confirmedThrough:T-1000,
 recovery:{earliestAfter:'c-000',earliestEventTime:T,originComplete:true,restartAfter:'c-000'},
 capabilities:{metrics:['views','likes','reposts'],discussion:true},
 topics:DEMO_TOPICS
};

const transitPost={topicId:'transit',recordId:'p-1',layer:'post',parentId:null,viewpointId:'increase',emotionId:'e05'};
const housingPost={topicId:'housing',recordId:'p-2',layer:'post',parentId:null,viewpointId:'regulate',emotionId:'e15'};
const transitComment={topicId:'transit',recordId:'c-1',layer:'comment',parentId:'p-1',viewpointId:'increase',emotionId:'e03'};
const transitReply={topicId:'transit',recordId:'r-1',layer:'reply',parentId:'c-1',viewpointId:'increase',emotionId:'e03'};

export const DEMO_EVENTS=[
 buildEvent(1,T,'topic.upsert',{
  topicId:'transit',
  title:'夜间公交与末班车',
  status:'active',
  bornAt:T-60*MINUTE,
  revision:2,
  viewpoints:[{id:'increase',label:'增加班次'},{id:'reduce',label:'减少班次'},{id:'subsidy',label:'夜间补贴'}],
  emotionTaxonomy:{id:'dutir',version:'1'},
  tags:['交通','夜间','末班车']
 }),
 buildEvent(2,T,'record.published',transitPost),
 buildEvent(3,T,'interaction.delta',{...transitPost,metric:'likes',delta:1}),
 buildEvent(4,T,'interaction.delta',{...transitPost,metric:'likes',delta:1}),
 buildEvent(5,T+1200,'record.published',housingPost),
 buildEvent(6,T+1500,'record.published',transitComment),
 buildEvent(7,T+2600,'record.published',transitReply),
 buildEvent(8,T+1800,'interaction.delta',{...transitPost,metric:'views',delta:100}),
 buildEvent(9,T+1900,'interaction.delta',{...transitComment,metric:'likes',delta:1}),
 buildEvent(10,T+2200,'interaction.delta',{...transitPost,metric:'reposts',delta:1}),
 buildEvent(11,T+2200,'stream.watermark',{confirmedThrough:T+2000}),
 buildEvent(12,T+5000,'metric.corrected',{
  revision:1,
  originalEventId:'e-003',
  changes:[{effectiveAt:T,topicId:'transit',layer:'post',viewpointId:'increase',emotionId:'e05',metric:'likes',delta:-1}]
 }),
 buildEvent(13,T+5200,'record.visibility',{topicId:'housing',recordId:'p-2',contentRevision:1,visibility:'hidden'})
];

const replayPage=(after,until,events,nextCursor,done)=>({contractVersion:1,sourceId:SOURCE,streamId:DEMO_STREAM,events,nextCursor,done});

// Two adjacent pages: the first ends on the watermark, the second starts with
// the correction for an already confirmed second.
export const DEMO_PAGES=[
 {
  after:'c-000',
  until:'c-013',
  limit:1000,
  value:replayPage('c-000','c-013',DEMO_EVENTS.slice(0,11),'c-011',false)
 },
 {
  after:'c-011',
  until:'c-013',
  limit:1000,
  value:replayPage('c-011','c-013',DEMO_EVENTS.slice(11),'c-013',true)
 }
];

export const DEMO_EMPTY_PAGE={
 after:'c-013',
 until:'c-013',
 value:replayPage('c-013','c-013',[],'c-013',true)
};

// The same first page delivered twice. Applying it to a state that already has
// it must not change any statistic.
export const DEMO_RETRY_PAGE=DEMO_PAGES[0];

const correctionJson=JSON.stringify(DEMO_EVENTS[11]);
const correctionCut=correctionJson.indexOf(',"changes"')+1;

// Live sample: a heartbeat, a duplicate watermark at the page boundary, the
// correction split over two data lines, the retraction, and a trailing
// heartbeat. CRLF line endings exercise the parser's normalization.
export const DEMO_SSE=[
 ': heartbeat',
 '',
 'id: c-011',
 'data: '+JSON.stringify(DEMO_EVENTS[10]),
 '',
 'id: c-012',
 'event: message',
 'data: '+correctionJson.slice(0,correctionCut),
 'data: '+correctionJson.slice(correctionCut),
 '',
 'id: c-013',
 'data: '+JSON.stringify(DEMO_EVENTS[12]),
 '',
 ': heartbeat',
 '',
 ''
].join('\r\n');

export const DEMO_TERMINAL_SSE=[
 'event: terminal',
 'data: '+JSON.stringify({error:'cursor_expired',sourceId:SOURCE,streamId:DEMO_STREAM,earliestAfter:'c-011',earliestEventTime:T+2200}),
 '',
 ''
].join('\n');

export const DEMO_DISCUSSION={
 topicId:'transit',
 posts:[{
  recordId:'p-1',
  parentId:null,
  layer:'post',
  occurredAt:T,
  viewpointId:'increase',
  emotionId:'e05',
  text:'末班车太早了，希望能加开班次。',
  contentRevision:1,
  metrics:{views:100,likes:2,reposts:1,comments:1},
  comments:[{
   recordId:'c-1',
   parentId:'p-1',
   layer:'comment',
   occurredAt:T+1500,
   viewpointId:'increase',
   emotionId:'e03',
   text:'同感，晚上十点以后很难等到车。',
   contentRevision:1,
   metrics:{likes:1,replies:1},
   replies:[{
    recordId:'r-1',
    parentId:'c-1',
    layer:'reply',
    occurredAt:T+2600,
    viewpointId:'increase',
    emotionId:'e03',
    text:'可以先查实时到站再出门。',
    contentRevision:1,
    metrics:{likes:0}
   }]
  }]
 }],
 nextCursor:null,
 totalPosts:1
};

export const HOUSING_DISCUSSION_REVOKED={topicId:'housing',posts:[],nextCursor:null,totalPosts:0};

export const DEMO_DISCUSSION_QUERY={topicId:'transit',from:T,to:T+60*MINUTE,sort:'time',limit:20};

export const ALLOWED_RECORDS={transit:['p-1','c-1','r-1'],housingRevoked:[]};

export const NEXT_SNAPSHOT={
 contractVersion:1,
 sourceId:SOURCE,
 streamId:NEXT_STREAM,
 cursor:'c-2-000',
 confirmedThrough:T+5900,
 recovery:{earliestAfter:'c-2-000',earliestEventTime:T+6000,originComplete:true,restartAfter:'c-2-000'},
 capabilities:{metrics:['views','likes','reposts'],discussion:true},
 topics:DEMO_TOPICS
};

export const NEXT_EVENTS=[
 buildEvent(1,T+6000,'record.published',{topicId:'transit',recordId:'p-3',layer:'post',parentId:null,viewpointId:'reduce',emotionId:'e10'},{streamId:NEXT_STREAM,cursorPrefix:'c-2-'}),
 buildEvent(2,T+6100,'stream.watermark',{confirmedThrough:T+6000},{streamId:NEXT_STREAM,cursorPrefix:'c-2-'})
];

// Minimal numeric case from V1-CONTRACT.md. A post at the integer second T gets
// two likes with the same viewpoint and emotion; after the watermark confirms
// T the initial heat is (10+2)*30=360 with both sub-scores at 360 and one
// publication. A correction then removes one like: the original version of T
// stays 360 and the latest becomes 330. If the correction arrives before T is
// first confirmed, the first sealed second T+30min is 165 in both versions.
const minimalPost={topicId:'transit',recordId:'p-min',layer:'post',parentId:null,viewpointId:'increase',emotionId:'e05'};
export const MINIMAL_CASE={
 second:T,
 topicId:'transit',
 recordId:'p-min',
 viewpointId:'increase',
 emotionId:'e05',
 events:[
  buildEvent(1,T,'record.published',minimalPost),
  buildEvent(2,T,'interaction.delta',{...minimalPost,metric:'likes',delta:1}),
  buildEvent(3,T,'interaction.delta',{...minimalPost,metric:'likes',delta:1}),
  buildEvent(4,T+100,'stream.watermark',{confirmedThrough:T})
 ],
 correction:buildEvent(5,T+2000,'metric.corrected',{
  revision:1,
  originalEventId:'e-003',
  changes:[{effectiveAt:T,topicId:'transit',layer:'post',viewpointId:'increase',emotionId:'e05',metric:'likes',delta:-1}]
 }),
 laterWatermark:buildEvent(6,T+30*MINUTE+100,'stream.watermark',{confirmedThrough:T+30*MINUTE}),
 expected:{
  afterConfirmAtSecondT:{heat:360,viewpoint:{increase:360},emotion:{e05:360},publications:1},
  afterCorrectionAtSecondT:{original:360,latest:330},
  afterCorrectionAtTPlus30:{original:180,latest:165},
  correctionBeforeFirstConfirmAtTPlus30:{original:165,latest:165}
 }
};

export const ERROR_FIXTURES={
 unauthorized:{status:401,body:{error:'unauthorized'}},
 invalidRequest:{status:400,body:{error:'invalid_request'}},
 streamChanged:{status:409,body:{error:'stream_changed',sourceId:SOURCE,streamId:NEXT_STREAM,earliestAfter:'c-2-000',earliestEventTime:T+6000}},
 cursorExpired:{status:410,body:{error:'cursor_expired',sourceId:SOURCE,streamId:DEMO_STREAM,earliestAfter:'c-011',earliestEventTime:T+2200}},
 topicNotFound:{status:404,body:{error:'topic_not_found'}},
 invalidCursor:{status:400,body:{error:'invalid_cursor'}}
};

const clone=value=>JSON.parse(JSON.stringify(value));
const brokenEvent=(index,occurredAt,type,data,overrides={})=>({...buildEvent(index,occurredAt,type,data),...overrides});

const likeData={...transitPost,metric:'likes',delta:1};

// Each case names the first failure code the validators must report. `setup`
// events are applied to a fresh state before the case value is checked.
export const ABNORMAL_EVENTS=[
 {id:'contract-version',value:brokenEvent(101,T,'interaction.delta',likeData,{contractVersion:2}),expected:'contract_version_unsupported'},
 {id:'unknown-type',value:brokenEvent(102,T,'reaction.ping',likeData),expected:'unknown_event_type'},
 {id:'missing-event-id',value:brokenEvent(103,T,'interaction.delta',likeData,{eventId:undefined}),expected:'invalid_field'},
 {id:'bad-time',value:brokenEvent(104,'not-a-time','interaction.delta',likeData),expected:'invalid_field'},
 {id:'negative-delta',value:brokenEvent(105,T,'interaction.delta',{...likeData,delta:-2}),expected:'invalid_field'},
 {id:'views-on-comment',value:brokenEvent(106,T,'interaction.delta',{...likeData,layer:'comment',metric:'views'}),expected:'views_on_non_post'},
 {id:'unknown-metric',value:brokenEvent(107,T,'interaction.delta',{...likeData,metric:'shares'}),expected:'invalid_field'},
 {id:'bad-layer',value:brokenEvent(108,T,'interaction.delta',{...likeData,layer:'thread'}),expected:'invalid_field'},
 {id:'comment-without-parent',value:brokenEvent(109,T,'record.published',{topicId:'transit',recordId:'c-x',layer:'comment',parentId:null,viewpointId:null,emotionId:null}),expected:'invalid_field'},
 {id:'reply-under-post',setup:[DEMO_EVENTS[1]],value:brokenEvent(110,T,'record.published',{topicId:'transit',recordId:'r-x',layer:'reply',parentId:'p-1',viewpointId:null,emotionId:null}),expected:'parent_layer_invalid'},
 {id:'bad-visibility',value:brokenEvent(111,T,'record.visibility',{topicId:'housing',recordId:'p-2',contentRevision:2,visibility:'shadow'}),expected:'invalid_field'},
 {id:'empty-correction',value:brokenEvent(112,T,'metric.corrected',{revision:1,changes:[]}),expected:'invalid_field'},
 {id:'missing-capability',value:brokenEvent(113,T+1800,'interaction.delta',{...transitPost,metric:'views',delta:100}),ctx:{capabilities:{metrics:['likes'],discussion:true}},expected:'metric_not_declared'},
 {id:'source-mismatch',value:brokenEvent(114,T,'interaction.delta',likeData,{sourceId:'other'}),ctx:{sourceId:SOURCE},expected:'source_mismatch'},
 {id:'stream-changed',value:NEXT_EVENTS[0],ctx:{streamId:DEMO_STREAM},expected:'stream_changed'},
 {id:'topic-revision-regression',setup:[DEMO_EVENTS[0]],value:brokenEvent(115,T,'topic.upsert',{...clone(DEMO_TOPICS[0]),revision:1}),expected:'topic_revision_regressed'}
];

export const ABNORMAL_BATCHES=[
 {id:'duplicate-content',elements:[DEMO_EVENTS[1],{...clone(DEMO_EVENTS[1]),data:{...clone(DEMO_EVENTS[1].data),viewpointId:'reduce'}}],expected:'event_id_conflict'},
 {id:'watermark-regression',elements:[DEMO_EVENTS[10],brokenEvent(120,T+2200,'stream.watermark',{confirmedThrough:T+1000})],expected:'watermark_regressed'},
 {id:'late-interaction',setup:[DEMO_EVENTS[10]],elements:[brokenEvent(121,T+1000,'interaction.delta',likeData)],expected:'late_event_after_watermark'},
 {id:'late-publication',setup:[DEMO_EVENTS[10]],elements:[brokenEvent(122,T+1000,'record.published',{topicId:'transit',recordId:'p-late',layer:'post',parentId:null,viewpointId:null,emotionId:null})],expected:'late_event_after_watermark'},
 {id:'correction-regression',setup:[DEMO_EVENTS[11]],elements:[brokenEvent(123,T+5000,'metric.corrected',{revision:1,changes:[{effectiveAt:T,topicId:'transit',layer:'post',viewpointId:'increase',emotionId:'e05',metric:'likes',delta:-1}]})],expected:'correction_revision_regressed'},
 {id:'cursor-conflict',setup:[DEMO_EVENTS[1]],elements:[brokenEvent(124,T,'interaction.delta',likeData,{cursor:'c-002'})],expected:'cursor_conflict'},
 {id:'cursor-regression',setup:[DEMO_EVENTS[1]],elements:[brokenEvent(125,T,'interaction.delta',likeData,{cursor:'c-001'})],expected:'cursor_regressed'},
 {id:'visibility-regression',setup:[DEMO_EVENTS[12]],elements:[brokenEvent(126,T+5300,'record.visibility',{topicId:'housing',recordId:'p-2',contentRevision:1,visibility:'deleted'})],expected:'content_revision_regressed'}
];

export const ABNORMAL_PAGES=[
 {id:'empty-nonterminal',after:'c-000',until:'c-013',value:replayPage('c-000','c-013',[],'c-000',false),expected:'cursor_stalled'},
 {id:'beyond-until',after:'c-011',until:'c-012',value:replayPage('c-011','c-012',[DEMO_EVENTS[12]],'c-013',true),expected:'invalid_page'},
 {id:'over-limit',after:'c-000',until:'c-013',limit:1,value:replayPage('c-000','c-013',[DEMO_EVENTS[0],DEMO_EVENTS[1]],'c-002',false),expected:'event_count_exceeded'},
 {id:'bad-terminal',after:'c-000',until:'c-013',value:replayPage('c-000','c-013',[],'c-012',true),expected:'invalid_page'}
];

export const ABNORMAL_SNAPSHOTS=[
 {id:'contract-version',value:{...DEMO_SNAPSHOT,contractVersion:2},expected:'contract_version_unsupported'},
 {id:'missing-recovery',value:{...DEMO_SNAPSHOT,recovery:null},expected:'invalid_field'},
 {id:'recovery-half',value:{...DEMO_SNAPSHOT,recovery:{...DEMO_SNAPSHOT.recovery,earliestAfter:null}},expected:'invalid_field'},
 {id:'duplicate-topic',value:{...DEMO_SNAPSHOT,topics:[...DEMO_TOPICS,DEMO_TOPICS[0]]},expected:'invalid_field'},
 {id:'topic-revision',value:{...DEMO_SNAPSHOT,topics:[{...DEMO_TOPICS[0],revision:0}]},expected:'invalid_field'},
 {id:'stream-mismatch',value:DEMO_SNAPSHOT,ctx:{expectStreamId:NEXT_STREAM},expected:'stream_changed'}
];

export const ABNORMAL_QUERIES=[
 {id:'window-order',value:{from:T+1000,to:T},expected:'invalid_request'},
 {id:'page-limit',value:{...DEMO_DISCUSSION_QUERY,limit:LIMITS.discussionPageMax+1},expected:'invalid_request'},
 {id:'sort',value:{...DEMO_DISCUSSION_QUERY,sort:'recent'},expected:'invalid_request'},
 {id:'cursor',value:{...DEMO_DISCUSSION_QUERY,cursor:''},expected:'invalid_request'}
];

export const ABNORMAL_DISCUSSIONS=[
 {id:'leaked-impressions',value:withMetrics({impressions:500}),expected:'internal_metric_leaked'},
 {id:'comment-views',value:withMetrics({views:10},'c-1'),expected:'internal_metric_leaked'},
 {id:'unknown-metric',value:withMetrics({shares:2}),expected:'unknown_metric'},
 {id:'revoked',value:DEMO_DISCUSSION,ctx:{revokedRecordIds:['c-1']},expected:'revoked_content_visible'},
 {id:'unexpected',value:DEMO_DISCUSSION,ctx:{allowedRecordIds:['p-1']},expected:'unexpected_record'},
 {id:'nesting',value:withNestedReply(),expected:'nesting_invalid'},
 {id:'stalled',value:{topicId:'transit',posts:[],nextCursor:'c-9'},expected:'discussion_cursor_stalled'},
 {id:'duplicate-record',value:{topicId:'transit',posts:[clone(DEMO_DISCUSSION.posts[0]),clone(DEMO_DISCUSSION.posts[0])],nextCursor:null,totalPosts:2},expected:'duplicate_record'},
 {id:'page-size',value:withExtraPost(),ctx:{limit:1},expected:'page_size_exceeded'},
 {id:'total-posts',value:{...clone(DEMO_DISCUSSION),totalPosts:0},expected:'invalid_field'}
];

function withMetrics(extra,recordId='p-1'){
 const value=clone(DEMO_DISCUSSION);
 const find=post=>{
  if(post.recordId===recordId)return post;
  for(const child of post.comments??[]){
   if(child.recordId===recordId)return child;
   for(const reply of child.replies??[])if(reply.recordId===recordId)return reply;
  }
  return null;
 };
 const target=find(value.posts[0]);
 target.metrics={...target.metrics,...extra};
 return value;
}

function withNestedReply(){
 const value=clone(DEMO_DISCUSSION);
 const reply=value.posts[0].comments[0].replies[0];
 reply.comments=[{recordId:'r-nested',parentId:'r-1',layer:'comment',occurredAt:T+3000,viewpointId:null,emotionId:null,text:'嵌套错误',contentRevision:1,metrics:{likes:0}}];
 return value;
}

function withExtraPost(){
 const value=clone(DEMO_DISCUSSION);
 const extra={...clone(DEMO_DISCUSSION.posts[0]),recordId:'p-4',occurredAt:T+1000};
 delete extra.comments;
 value.posts=[extra,...value.posts];
 value.totalPosts=2;
 return value;
}

export const ABNORMAL_ERRORS=[
 {id:'missing-recovery',status:410,body:{error:'cursor_expired'},expected:'invalid_error_body'},
 {id:'wrong-status',status:400,body:clone(ERROR_FIXTURES.cursorExpired.body),expected:'invalid_error_body'},
 {id:'unknown-code',status:400,body:{error:'rate_limited'},expected:'unknown_error_code'}
];

export const ABNORMAL_SSE=[
 {id:'id-mismatch',frame:{event:'message',id:'c-999',data:JSON.stringify(DEMO_EVENTS[12]),heartbeat:false},expected:'sse_id_mismatch'},
 {id:'missing-id',frame:{event:'message',id:null,data:JSON.stringify(DEMO_EVENTS[12]),heartbeat:false},expected:'sse_id_missing'},
 {id:'terminal-with-id',frame:{event:'terminal',id:'c-999',data:JSON.stringify(ERROR_FIXTURES.cursorExpired.body),heartbeat:false},expected:'terminal_frame_with_id'},
 {id:'terminal-json',frame:{event:'terminal',id:null,data:'{"error":',heartbeat:false},expected:'invalid_json'},
 {id:'unknown-frame',frame:{event:'control',id:null,data:'{}',heartbeat:false},expected:'sse_unknown_frame'}
];

// Oversized frames are generated so the fixture module stays small.
export function makeOversizedSseFrame(bytes=LIMITS.sseFrameBytes+1024){
 return 'id: c-999\ndata: {"note":"'+'x'.repeat(bytes)+'"}\n\n';
}
export function makeLargePage(bytes=LIMITS.replayBytes+1024){
 const event=clone(DEMO_EVENTS[5]);
 event.data={...event.data,note:'x'.repeat(Math.max(0,bytes-1024))};
 return replayPage('c-000',event.cursor,[event],event.cursor,true);
}

// A page whose individual events stay under the cap but whose total exceeds it.
export function makeWidePage(bytes=LIMITS.replayBytes+1024){
 const events=DEMO_EVENTS.slice(1,6).map(event=>({...clone(event),data:{...clone(event.data),note:'x'.repeat(Math.max(0,Math.ceil(bytes/5)))}}));
 const last=events[events.length-1].cursor;
 return replayPage('c-000',last,events,last,true);
}

// Demo-only fault controls, frozen here so V1-04 implements the triggers and
// V1-06 runs the same expectations.
export const FAULT_SCENARIOS=[
 {id:'pause',control:{action:'pause'},expect:{subscription:'open',confirmation:'stops advancing'}},
 {id:'resume',control:{action:'resume'},expect:{confirmation:'catches up from the last applied cursor'}},
 {id:'speed',control:{action:'speed',value:8},expect:{subscription:'open',confirmation:'advances faster'}},
 {id:'slow',control:{action:'speed',value:.1},expect:{subscription:'open'}},
 {id:'seek',control:{action:'seek',at:T0},expect:{error:'stream_changed',oldCursor:'expired'}},
 {id:'duplicate-delivery',control:{action:'duplicate',count:10},expect:{duplicates:'ignored, no double counting'}},
 {id:'disconnect',control:{action:'disconnect'},expect:{reconnect:'resumes from the last applied cursor'}},
 {id:'cursor-expire',control:{action:'expire'},expect:{error:'cursor_expired',recovery:'earliestAfter'}},
 {id:'retract',control:{action:'retract',recordId:'p-2'},expect:{content:'invalidated',statistics:'unchanged until metric.corrected'}},
 {id:'correct',control:{action:'correct',effectiveAt:T0,metric:'likes',delta:-1},expect:{versions:'original and latest both queryable'}}
];

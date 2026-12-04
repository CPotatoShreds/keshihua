// Platform transport for v1 (V1-03): HTTP JSON, SSE parsing, auth, error
// normalization and the 4 MiB page fallback. Validation always runs through the
// shared contract; a replay page is applied to the caller's stream state only
// after its size checks pass.

import {createSseParser} from '../../shared/v1/sse.js';
import {
 applyEvent,
 validatePlatformError,
 validateReplayPage,
 validateSnapshot,
 validateSseFrame
} from '../../shared/v1/contract.js';

export class SourceError extends Error{
 constructor(code,status=0,body=null){
  super(code);
  this.name='SourceError';
  this.code=code;
  this.status=status;
  this.body=body;
 }
}

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export function createSourceClient({baseUrl,token,fetchImpl=globalThis.fetch,timeoutMs=15000,idleMs=15000,log=()=>{},requireReplay=true}={}){
 const root=String(baseUrl).replace(/\/+$/,'');
 const authHeaders=token?{Authorization:'Bearer '+token}:{};

 async function errorFrom(response){
  let body=null;
  try{body=await response.json();}catch{}
  const code=body?.error??(response.status===401?'unauthorized':'http_'+response.status);
  return new SourceError(code,response.status,body);
 }

 async function request(path,{signal,accept='application/json'}={}){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  const merged=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  try{
   return await fetchImpl(root+path,{headers:{Accept:accept,...authHeaders},signal:merged});
  }catch(error){
   if(signal?.aborted)throw error;
   throw new SourceError('network_error',0,{message:String(error?.message??error)});
  }finally{
   clearTimeout(timer);
  }
 }

 async function snapshot(){
  const response=await request('/v1/snapshot');
  if(response.status!==200)throw await errorFrom(response);
  const body=await response.json();
  const check=validateSnapshot(body,{requireReplay});
  if(!check.ok)throw new SourceError(check.errors[0].code,200,body);
  return body;
 }

 async function replay({after,until,limit=1000,state,sourceId,streamId,capabilities,signal}={}){
  let size=limit;
  for(let attempt=0;attempt<4;attempt++){
   const response=await request('/v1/replay?after='+encodeURIComponent(after)+'&until='+encodeURIComponent(until)+'&limit='+size,{signal});
   if(response.status!==200)throw await errorFrom(response);
   const body=await response.json();
   const check=validateReplayPage(body,{sourceId,streamId,after,until,limit:size,state,capabilities});
   if(check.ok)return {page:body,check};
   if(check.errors.some(item=>item.code==='page_too_large')&&size>1){
    size=Math.max(1,Math.floor(size/2));
    log('[v1-transport] page too large, retrying with limit '+size);
    continue;
   }
   throw new SourceError(check.errors[0].code,200,body);
  }
  throw new SourceError('page_too_large',200,null);
 }

 // Streams live frames until the caller aborts or a terminal frame arrives.
 // onEvent is awaited, so a slow storage commit pauses the socket instead of
 // growing an unbounded queue.
 async function events({after,state,sourceId,streamId,capabilities,signal,onConnected=()=>{},onEvent=async()=>{},onHeartbeat=()=>{}}={}){
  const controller=new AbortController();
  const merged=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  let idleTimer=null;
  const resetIdle=()=>{
   clearTimeout(idleTimer);
   idleTimer=setTimeout(()=>controller.abort(),idleMs);
  };
  resetIdle();
  let response;
  try{
   response=await fetchImpl(root+'/v1/events?after='+encodeURIComponent(after),{
    headers:{Accept:'text/event-stream',...authHeaders},
    signal:merged
   });
  }catch(error){
   clearTimeout(idleTimer);
   if(signal?.aborted)throw error;
   throw new SourceError('network_error',0,{message:String(error?.message??error)});
  }
  if(response.status!==200){
   clearTimeout(idleTimer);
   throw await errorFrom(response);
  }
  const parser=createSseParser();
  const reader=response.body.getReader();
  try{
   await onConnected();
   while(true){
    const {value,done}=await reader.read();
    if(done)throw new SourceError('stream_ended',200,null);
    resetIdle();
    const parsed=parser.push(value);
    if(parsed.error)throw new SourceError(parsed.error.code,200,parsed.error);
    for(const frame of parsed.frames){
     if(frame.heartbeat){onHeartbeat(frame);continue;}
     if(frame.event==='terminal'){
      let body=null;
      try{body=JSON.parse(frame.data);}catch{}
      throw new SourceError(body?.error??'terminal',200,body);
     }
     const check=validateSseFrame(frame,{sourceId,streamId,capabilities,state});
     if(!check.ok)throw new SourceError(check.errors[0].code,200,{errors:check.errors});
     if(check.duplicate)continue;
     applyEvent(state,check.event);
     await onEvent(check.event);
    }
   }
  }catch(error){
   if(signal?.aborted)throw error;
   if(error?.name==='AbortError'||controller.signal.aborted)throw new SourceError('heartbeat_timeout',0,null);
   throw error;
  }finally{
   clearTimeout(idleTimer);
   reader.cancel().catch(()=>{});
  }
 }

 async function discussion(topicId,params={},{signal}={}){
  const query=new URLSearchParams();
  for(const [key,value] of Object.entries(params))if(value!==undefined&&value!==null)query.set(key,String(value));
  const response=await request('/v1/topics/'+encodeURIComponent(topicId)+'/discussion?'+query.toString(),{signal});
  if(response.status!==200)throw await errorFrom(response);
  return response.json();
 }

 return {snapshot,replay,events,discussion,baseUrl:root,errorFrom};
}

export {sleep};

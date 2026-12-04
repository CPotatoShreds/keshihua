// Incremental SSE parser for the v1 platform stream (V1-CONTRACT.md):
// handles arbitrary chunk boundaries, CRLF/CR/LF lines, multi-line `data:`,
// comments as heartbeats and the 256 KiB single-frame limit. The parser follows
// the WHATWG line rules: an incomplete block at EOF is discarded, not emitted.

import {LIMITS} from './contract.js';

export function createSseParser({maxFrameBytes=LIMITS.sseFrameBytes}={}){
 let buffer='';
 let pending=null;
 let frameBytes=0;
 let dead=null;
 let frames=[];
 let swallowLF=false;
 const decoder=new TextDecoder();

 function current(){return pending??(pending={data:[],id:null,event:null,comments:0});}
 function fail(detail){
  if(!dead)dead={code:'sse_frame_too_large',message:detail};
 }
 function dispatch(){
  if(!pending)return;
  const frame=pending;
  pending=null;
  frameBytes=0;
  const heartbeat=frame.data.length===0&&frame.id===null&&frame.event===null;
  frames.push({
   event:heartbeat?'heartbeat':frame.event??'message',
   id:frame.id,
   data:frame.data.join('\n'),
   comments:frame.comments,
   heartbeat
  });
 }
 function consumeLine(line){
  if(line===''){dispatch();return;}
  // A comment is a heartbeat, not an event field.
  if(line.startsWith(':')){current().comments++;return;}
  const colon=line.indexOf(':');
  const field=colon<0?line:line.slice(0,colon);
  let value=colon<0?'':line.slice(colon+1);
  if(value.startsWith(' '))value=value.slice(1);
  if(field==='data'){
   current().data.push(value);
   frameBytes+=value.length+1;
   if(frameBytes>maxFrameBytes)fail('frame exceeds '+maxFrameBytes+' bytes');
  }else if(field==='id'){
   current().id=value;
   frameBytes+=value.length;
  }else if(field==='event'){
   current().event=value;
   frameBytes+=value.length;
  }
  // `retry` and unknown fields are ignored per the SSE specification.
 }
 function feed(text){
  // A leading LF after a CR that ended the previous chunk belongs to CRLF.
  if(swallowLF&&text.startsWith('\n'))text=text.slice(1);
  swallowLF=false;
  buffer+=text;
  let start=0;
  for(let index=0;index<buffer.length&&!dead;index++){
   const character=buffer[index];
   if(character!=='\n'&&character!=='\r')continue;
   consumeLine(buffer.slice(start,index));
   if(character==='\r'){
    if(index+1<buffer.length&&buffer[index+1]==='\n')index++;
    else if(index===buffer.length-1)swallowLF=true;
   }
   start=index+1;
  }
  buffer=buffer.slice(start);
  if(!dead&&buffer.length>maxFrameBytes)fail('unterminated line exceeds '+maxFrameBytes+' bytes');
 }
 function take(){
  const out=frames;
  frames=[];
  return out;
 }

 return {
  push(chunk){
   if(dead)return {frames:[],error:dead};
   const text=typeof chunk==='string'?chunk:decoder.decode(chunk,{stream:true});
   if(!text)return {frames:[],error:null};
   feed(text);
   return {frames:take(),error:dead};
  },
  end(){
   if(dead){pending=null;buffer='';swallowLF=false;return {frames:take(),error:dead,incomplete:false};}
   // Per the SSE specification a partial line and an unterminated event block
   // are discarded when the stream ends.
   const incomplete=buffer.length>0||pending!==null;
   pending=null;
   buffer='';
   frameBytes=0;
   swallowLF=false;
   return {frames:take(),error:null,incomplete};
  }
 };
}

export function parseSseText(text,options={}){
 const parser=createSseParser(options);
 const first=parser.push(text);
 const last=parser.end();
 return {frames:[...first.frames,...last.frames],error:first.error??last.error,incomplete:last.incomplete};
}

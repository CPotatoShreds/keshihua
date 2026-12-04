// Main-thread client for the storage worker (V1-02). One queue, one worker,
// promise-based calls; the ingest loop awaits each commit before publishing a
// new public snapshot. `inline:true` runs the same operations on the caller's
// thread for small deterministic tests.

import {Worker} from 'node:worker_threads';
import {openStoreOps} from './store-ops.js';

class WorkerStore{
 constructor(worker,timeoutMs){
  this.worker=worker;
  this.timeoutMs=timeoutMs;
  this.nextId=1;
  this.pending=new Map();
  this.closed=false;
  worker.on('message',message=>{
   if(message.boot){
    if(!message.ok)this.failAll(new Error(message.error?.message??'storage worker failed to open'));
    return;
   }
   const entry=this.pending.get(message.id);
   if(!entry)return;
   this.pending.delete(message.id);
   clearTimeout(entry.timer);
   if(message.ok)entry.resolve(message.result);
   else{
    const error=new Error(message.error?.message??'storage operation failed');
    error.code=message.error?.code??'store_error';
    entry.reject(error);
   }
  });
  worker.on('error',error=>this.failAll(error));
  worker.on('exit',code=>{
   if(!this.closed)this.failAll(new Error('storage worker exited with code '+code));
  });
 }

 call(type,payload){
  if(this.closed)return Promise.reject(new Error('store is closed'));
  const id=this.nextId++;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{
    this.pending.delete(id);
    reject(Object.assign(new Error('storage operation '+type+' timed out'),{code:'store_timeout'}));
   },this.timeoutMs);
   this.pending.set(id,{resolve,reject,timer});
   this.worker.postMessage({id,type,payload});
  });
 }

 failAll(error){
  for(const entry of this.pending.values()){
   clearTimeout(entry.timer);
   entry.reject(error);
  }
  this.pending.clear();
 }

 async close(){
  if(this.closed)return;
  try{await this.call('close');}catch{}
  this.closed=true;
  await this.worker.terminate();
 }
}

class InlineStore{
 constructor(workerData,timeoutMs){
  this.ops=openStoreOps(workerData);
  this.timeoutMs=timeoutMs;
  this.closed=false;
 }
 async call(type,payload){
  if(this.closed)throw new Error('store is closed');
  return this.ops[type](payload);
 }
 async close(){
  if(this.closed)return;
  this.closed=true;
  this.ops.close();
 }
}

export async function openStore({stateDir,budgetBytes,projectorVersion,retention,now,inline=false,timeoutMs=60000,workerUrl=new URL('./store-worker.js',import.meta.url)}={}){
 if(!stateDir)throw new Error('stateDir required');
 const workerData={stateDir,budgetBytes,projectorVersion,retention,now};
 let backend;
 if(inline)backend=new InlineStore(workerData,timeoutMs);
 else{
  const worker=new Worker(workerUrl,{workerData});
  backend=new WorkerStore(worker,timeoutMs);
 }
 // A tiny handshake makes worker-open failures surface at the call site.
 await backend.call('open');
 return {
  open:()=>backend.call('open'),
  status:()=>backend.call('status'),
  beginSegment:payload=>backend.call('beginSegment',payload),
  applyBatch:payload=>backend.call('applyBatch',payload),
  readPoint:payload=>backend.call('readPoint',payload),
  readRange:payload=>backend.call('readRange',payload),
  readPreview:payload=>backend.call('readPreview',payload),
  readOverviewAdmissions:payload=>backend.call('readOverviewAdmissions',payload),
  readFrames:payload=>backend.call('readFrames',payload),
  readCoverage:()=>backend.call('readCoverage'),
  exportCheckpoint:payload=>backend.call('exportCheckpoint',payload),
  importCheckpoint:payload=>backend.call('importCheckpoint',payload),
  close:()=>backend.close(),
  inline,
  stateDir
 };
}

// Storage worker entry (V1-02). SQLite and the projection run off the main
// thread; this file only translates messages into StoreOps calls.

import {parentPort,workerData} from 'node:worker_threads';
import {openStoreOps} from './store-ops.js';

const HANDLERS={
 open:(ops)=>ops.open(),
 status:(ops)=>ops.status(),
 beginSegment:(ops,payload)=>ops.beginSegment(payload),
 applyBatch:(ops,payload)=>ops.applyBatch(payload),
 readPoint:(ops,payload)=>ops.readPoint(payload),
 readRange:(ops,payload)=>ops.readRange(payload),
 readPreview:(ops,payload)=>ops.readPreview(payload),
 readOverviewAdmissions:(ops,payload)=>ops.readOverviewAdmissions(payload),
 readFrames:(ops,payload)=>ops.readFrames(payload),
 readCoverage:(ops)=>ops.readCoverage(),
 exportCheckpoint:(ops,payload)=>ops.exportCheckpoint(payload?.file??null),
 importCheckpoint:(ops,payload)=>ops.importCheckpoint(payload?.file??payload?.document),
 close:(ops)=>{ops.close();return {closed:true};}
};

function failure(error){
 return {code:error?.code??'store_error',message:String(error?.message??error)};
}

let ops=null;
try{
 ops=openStoreOps(workerData);
}catch(error){
 parentPort.postMessage({boot:true,ok:false,error:failure(error)});
}

parentPort.on('message',message=>{
 const id=message?.id;
 if(!ops){
  parentPort.postMessage({id,ok:false,error:{code:'store_unavailable',message:'storage worker did not open'}});
  return;
 }
 try{
  const handler=HANDLERS[message?.type];
  if(!handler)throw Object.assign(new Error('unknown store operation '+message?.type),{code:'invalid_operation'});
  parentPort.postMessage({id,ok:true,result:handler(ops,message.payload)});
 }catch(error){
  parentPort.postMessage({id,ok:false,error:failure(error)});
 }
});

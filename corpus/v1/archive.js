// Read-only access to a v1 demo archive (V1-04). The event index is a compact
// binary array of (offset, length, time) entries, so a 7-day / 7,000,000-record
// archive does not need one JavaScript object per event in memory. Watermark and
// directory-update indices are small arrays in the manifest.

import fs from 'node:fs';
import path from 'node:path';

export function cursorFor(generation,index){
 return 'c-'+generation+'-'+String(index+1).padStart(6,'0');
}

export function parseCursor(cursor){
 if(typeof cursor!=='string')return null;
 const match=/^c-(\d+)-(\d+)$/.exec(cursor);
 if(!match)return null;
 return {generation:Number(match[1]),index:Number(match[2])-1};
}

export function openArchive(dir){
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
 const indexFile=path.join(dir,manifest.indexFile??'events/index.bin');
 const entries=manifest.indexBytesPerEntry??20;
 if(!fs.existsSync(indexFile))throw new Error('v1 archive index missing: '+indexFile+' (rebuild the archive)');
 const indexBuffer=fs.readFileSync(indexFile);
 const count=Math.floor(indexBuffer.length/entries);
 const fd=fs.openSync(path.join(dir,manifest.eventFile),'r');
 const watermarks=Array.isArray(manifest.watermarks)?manifest.watermarks:[];
 const directoryUpdates=Array.isArray(manifest.directoryUpdates)?manifest.directoryUpdates:[];
 const discussionCache=new Map();

 const offsetAt=index=>indexBuffer.readDoubleLE(index*entries);
 const lengthAt=index=>indexBuffer.readUInt32LE(index*entries+8);
 const timeAt=index=>indexBuffer.readDoubleLE(index*entries+12);

 function readEvent(index){
  if(index<0||index>=count)return null;
  const length=lengthAt(index);
  const buffer=Buffer.allocUnsafe(length);
  fs.readSync(fd,buffer,0,length,offsetAt(index));
  return JSON.parse(buffer.toString('utf8'));
 }

 function indexForCursor(cursor,generation=null){
  const parsed=parseCursor(cursor);
  if(!parsed)return null;
  if(generation!==null&&parsed.generation!==generation)return null;
  if(parsed.index<0||parsed.index>=count)return null;
  return parsed.index;
 }

 function firstIndexAtOrAfter(time){
  let low=0,high=count;
  while(low<high){
   const middle=(low+high)>>1;
   if(timeAt(middle)<time)low=middle+1;
   else high=middle;
  }
  return low;
 }

 function lastWatermarkAtOrBefore(position){
  let low=0,high=watermarks.length;
  while(low<high){
   const middle=(low+high)>>1;
   if(watermarks[middle]<=position)low=middle+1;
   else high=middle;
  }
  return low?watermarks[low-1]:-1;
 }

 function readRange(from,to){
  const events=[];
  for(let index=Math.max(0,from);index<=to&&index<count;index++)events.push(readEvent(index));
  return events;
 }

 function recordsFor(topicId){
  if(discussionCache.has(topicId)){
   const cached=discussionCache.get(topicId);
   discussionCache.delete(topicId);
   discussionCache.set(topicId,cached);
   return cached;
  }
  const file=path.join(dir,'discussion',topicId+'.ndjson');
  if(!fs.existsSync(file))return null;
  const records=fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  discussionCache.set(topicId,records);
  if(discussionCache.size>4)discussionCache.delete(discussionCache.keys().next().value);
  return records;
 }

 function close(){try{fs.closeSync(fd);}catch{}}

 return {
  dir,
  manifest,
  count,
  watermarks,
  directoryUpdates,
  indexBytesPerEntry:entries,
  readEvent,
  readRange,
  indexForCursor,
  firstIndexAtOrAfter,
  lastWatermarkAtOrBefore,
  recordsFor,
  timeAt,
  offsetAt,
  lengthAt,
  close
 };
}

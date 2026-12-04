import test from 'node:test';
import assert from 'node:assert/strict';
import {detailViewport,timelineSampling,timelineViewport,zoomViewport} from '../src/live.js';
import {STEP} from '../shared/catalog.js';
test('detail auto view anchors the first event while the right edge follows fractional playback time',()=>{
 const birth=100000;
 const a=detailViewport(birth,130123,0,180000),b=detailViewport(birth,130139.67,0,180000);
 assert.equal(a.start,birth);assert.equal(b.start,birth);assert.equal(a.end,130123);assert.equal(b.end,130139.67);
 assert.ok(b.span>a.span);assert.deepEqual(detailViewport(birth,130123,0,190000),a,'paused view must not drift as new data arrives');
});
test('detail click freezes the entire window; manual range, retention and birth boundaries stay valid',()=>{
 const before=detailViewport(100000,160000,0,180000);
 assert.deepEqual(detailViewport(100000,130000,0,190000,'auto',{end:before.end,span:before.span}),before);
 const reset=detailViewport(100000,130000,0,190000);assert.equal(reset.start,100000);assert.equal(reset.end,130000);
 const narrow=detailViewport(100000,160000,0,190000,15000);assert.equal(narrow.start,145000);
 const young=detailViewport(100000,102000,0,103000);assert.equal(young.start,100000);assert.equal(young.span,STEP);
 const prebirth=detailViewport(100000,90000,0,160000);assert.equal(prebirth.start,100000);assert.ok(prebirth.span>0);
 const expired=detailViewport(100000,180000,120000,190000);assert.equal(expired.start,120000);assert.ok(expired.truncated);
});

test('wheel zoom keeps the time under an off-center pointer and respects the minimum span',()=>{
 const view=timelineViewport(900000,600000,0,1200000),fraction=.2;
 const zoomed=zoomViewport(view,.5,fraction,0,1200000);
 assert.equal(zoomed.start+zoomed.span*fraction,view.start+view.span*fraction);
 const closest=zoomViewport(zoomed,.001,fraction,0,1200000);
 assert.equal(closest.span,60000);
 assert.equal(zoomViewport(closest,.5,fraction,0,1200000),closest);
});

test('panning and maximum zoom never extend outside recorded history or before a detail topic',()=>{
 const oldest=100000,latest=700000;
 const full=timelineViewport(latest,800000,oldest,latest);
 assert.deepEqual(full,{start:oldest,end:latest,span:600000});
 const short=timelineViewport(latest,800000,oldest,oldest+12000);
 assert.deepEqual(short,{start:oldest,end:oldest+12000,span:12000});
 const view=timelineViewport(480000,180000,oldest,latest);
 const options={stopAtStart:true};
 const wide=zoomViewport(view,5,.8,oldest,latest,options);
 assert.equal(wide.start,oldest);
 assert.equal(wide.start+wide.span*.8,view.start+view.span*.8);
 assert.equal(zoomViewport(wide,2,.25,oldest,latest,options),wide);
 const past=timelineViewport(-100,view.span,oldest,latest);
 assert.equal(past.start,oldest);
 assert.equal(timelineViewport(latest+100,view.span,oldest,latest).end,latest);
});

test('aligned area paths cover both chart edges when zoom exposes a partial sampling interval',()=>{
 const end=1795675125001;
 for(const span of [STEP,60000,7*86400000]){
  for(const width of [310,1162]){
   const {start,step,first,last,shift}=timelineSampling(end,span,width);
   const left=(first*step+shift)*width/span;
   const right=(last*step+shift)*width/span;
   assert.ok(start+first*step<end-span);
   assert.ok(left<0&&right>width,`path [${left}, ${right}] must cover the full ${width}px plot`);
  }
 }
});

import {HEAT_DISPLAY_SCALE} from '../shared/heat.js';
import {BUBBLE_RETIRE_HEAT,BUBBLE_TAPER_HEAT} from '../shared/overview.js';

export const MIN_NAVIGABLE_TOPIC_HEAT=HEAT_DISPLAY_SCALE*.5;
export const BUBBLE_FLIGHT_MS=560;
const TAPER_AFTER_ADMISSION_MS=30*60_000;

// Show a topic's actual rise during backtracking. Once admitted, let the face
// taper continuously to zero as heat approaches the retirement threshold.
export function bubbleVisibleFraction(heat,time,admittedAt){
 if(heat<=0)return 0;
 const elapsed=Math.max(0,Math.min(1,(time-admittedAt)/TAPER_AFTER_ADMISSION_MS));
 const taper=Math.max(0,Math.min(1,(heat-BUBBLE_RETIRE_HEAT)/(BUBBLE_TAPER_HEAT-BUBBLE_RETIRE_HEAT)));
 return 1-elapsed*(1-taper);
}

export function overviewBubbleTopics(topics,values,time,admissions){
 const admitted=new Map(admissions.map(item=>[item.id,item.at]));
 return topics.filter(topic=>admitted.has(topic.id)&&topic.bornAt<=time&&bubbleVisibleFraction(values[topic.id]?.heat??0,time,admitted.get(topic.id))>0)
  .sort((a,b)=>values[b.id].heat-values[a.id].heat||a.id.localeCompare(b.id));
}

export function bubbleFlightX(target,radius,width,progress,side){
 const origin=side==='left'?-radius-8:width+radius+8;
 const remaining=(1-Math.max(0,Math.min(1,progress)))**3;
 return target+(origin-target)*remaining;
}

export function liveBubbleEntrants(previous,admissions){
 if(!previous||previous===admissions)return [];
 const known=new Set(previous.map(({id})=>id));
 return admissions.filter(({id})=>!known.has(id)).map(({id})=>id);
}

export function approachBubbleRadius(before,target,seconds,scale){
 const next=target+(before-target)*Math.exp(-seconds/.075);
 return Math.abs(next-target)*scale<.35?target:next;
}

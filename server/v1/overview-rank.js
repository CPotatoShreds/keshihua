import {decay} from './model.js';
import {OVERVIEW_RANK_SIZE} from '../../shared/overview.js';

// Decay multiplies every topic by the same factor between events, so only
// seconds with changed anchors can introduce a newly ranked topic.
export function advanceOverviewRank(rows,scores,admitted,onAdmit){
 let second=null,needsRanking=false;
 const rank=()=>{
  if(!needsRanking)return;
  const leaders=[...scores].map(([id,[heat,at]])=>({id,heat:heat*decay(second-at)}))
   .filter(({heat})=>heat>=.5)
   .sort((a,b)=>b.heat-a.heat||a.id.localeCompare(b.id))
   .slice(0,OVERVIEW_RANK_SIZE);
  for(const {id} of leaders){
   if(admitted.has(id))continue;
   admitted.add(id);
   onAdmit(id,second);
  }
 };
 for(const {topic_id:id,time,heat} of rows){
  const at=Math.ceil(time/1000)*1000;
  if(second!==at){rank();second=at;needsRanking=false;}
  const [before,previous]=scores.get(id)??[0,at];
  scores.set(id,[before*decay(at-previous)+heat*decay(at-time),at]);
  needsRanking||=!admitted.has(id)||heat<0;
 }
 rank();
}

import {apiFetch} from './api-fetch.js';
import {useEffect,useMemo,useRef,useState} from 'react';
import {groupEmotions} from '../shared/dutir';

async function getJson(url,signal){
 const response=await apiFetch(url,{signal});
 if(!response.ok)throw new Error(url+' '+response.status);
 return response.json();
}

export function useTopicData({topic,time,heat,opinion,emotion,tuning,tab,live=false}){
 const refreshTime=live?Math.floor(time/60000):time;
 const windowMs=Math.max(5,Number(tuning.textWindow)||60)*60000;
 const [words,setWords]=useState([]);
 const [wordWindow,setWordWindow]=useState(null);
 const [wordState,setWordState]=useState('idle');
 const [discussion,setDiscussion]=useState(null);
 const [discussionState,setDiscussionState]=useState('idle');
 const [loadingMore,setLoadingMore]=useState(false);
 const discussionParams=useRef(null);
 const pageRequest=useRef(null);

 useEffect(()=>{
  if(tab!=='cloud')return;
  const controller=new AbortController();
  const timer=setTimeout(()=>{
   setWordState('loading');
   const params=new URLSearchParams({
    limit:'80',
    opinion:opinion===null||opinion===undefined?'':String(opinion),
    emotion:emotion||'',
    from:String(Math.max(topic.bornAt,time-windowMs)),
    to:String(time)
   });
   getJson(`/api/topic/${encodeURIComponent(topic.id)}/words?`+params,controller.signal)
    .then(json=>{if(!controller.signal.aborted){setWords(json.words||[]);setWordWindow({from:params.get('from'),to:params.get('to')});setWordState('ready');}})
    .catch(error=>{if(error.name!=='AbortError'){setWords([]);setWordState('error');}});
  },200);
  return()=>{clearTimeout(timer);controller.abort();};
 },[topic.id,refreshTime,opinion,emotion,tuning.textWindow,tab]);

 useEffect(()=>{
  if(tab!=='discussion')return;
  const controller=new AbortController();
  setDiscussion(null);setLoadingMore(false);setDiscussionState('loading');
  const discussionWindowMs=Math.max(1,Number(tuning.discussionWindow)||6)*3600000;
  const params={
   limit:String(tuning.discussionPage||20),
   sort:tuning.discussionSort||'hot',
   opinion:opinion===null||opinion===undefined?'':String(opinion),
   emotion:emotion||'',
   from:String(Math.max(topic.bornAt,time-discussionWindowMs)),
   to:String(time)
  };
  discussionParams.current=params;
  getJson(`/api/topic/${encodeURIComponent(topic.id)}/discussion?`+new URLSearchParams(params),controller.signal)
   .then(json=>{if(!controller.signal.aborted){setDiscussion(json);setDiscussionState('ready');}})
   .catch(error=>{if(error.name!=='AbortError'){setDiscussionState('error');}});
  return ()=>{
   controller.abort();
   pageRequest.current?.abort();
   pageRequest.current=null;
   discussionParams.current=null;
  };
 },[topic.id,refreshTime,opinion,emotion,tab,tuning.discussionPage,tuning.discussionSort,tuning.discussionWindow,tuning.textWindow]);

 const loadMore=async()=>{
  if(!discussion?.next||!discussionParams.current||pageRequest.current)return;
  const query=discussionParams.current,controller=new AbortController();
  pageRequest.current=controller;
  setLoadingMore(true);
  try{
   const params={...query,cursor:discussion.next};
   const json=await getJson(`/api/topic/${encodeURIComponent(topic.id)}/discussion?`+new URLSearchParams(params),controller.signal);
   if(!controller.signal.aborted&&discussionParams.current===query){
    setDiscussion(previous=>({...json,posts:[...(previous?.posts||[]),...json.posts]}));
   }
  }catch{}finally{
   if(pageRequest.current===controller){
    pageRequest.current=null;
    setLoadingMore(false);
   }
  }
 };

 const emotions=heat?.emotions?.[topic.id];
 const emotionRing=useMemo(()=>groupEmotions(emotions??{}),[emotions]);

 return {
  words,wordWindow,wordState,
  discussion,discussionState,loadingMore,loadMore,
  emotionRing
 };
}

import React,{useMemo,useState} from 'react';
import {GitFork,RotateCcw} from 'lucide-react';
import {number,useHeatHistory} from './live';
import {groupEmotions} from '../shared/dutir';
import {Discussion} from './discussion';
import {WordTree} from './word-tree';
import {useTopicData} from './topic-data';
import {useCompositionShares} from './chart-motion';
import {Cloud,CompositionRing} from './detail-visuals';
import {Mark,names} from './detail-icons';
import './detail-stage.css';

const FACES=['cloud','opinion','emotion'];
const ZERO=[0,0,0,0,0];

function AnalysisCard({face,items,total,posts,neutralShare,focused,empty,raw,onTab,discussion}){
 const opinion=face==='opinion';
 return <section className={'analysis-card analysis-'+face} aria-label={names[face]+'明细'}>
  <header className="analysis-card-head">
   <div className="analysis-tabs" role="group" aria-label="分析卡内容">
    <button type="button" aria-pressed={!raw} onClick={()=>onTab(false)}>{names[face]}明细</button>
    <button type="button" aria-pressed={raw} onClick={()=>onTab(true)}>原始语料</button>
   </div>
  </header>
  {raw?<div className="analysis-discussion">{discussion}</div>:total>0&&!empty?<div className="analysis-card-body">
   <div className="analysis-metrics">
    <div><span>{opinion?'话题总热度':'情绪总热度'}</span><strong>{number(total)}</strong></div>
    <div><span title={opinion?undefined:'含中性及未标注记录'}>{opinion?'近一小时发言':'无情绪占比'}</span><strong>{opinion?number(posts):neutralShare+'%'}</strong></div>
   </div>
   <table className="analysis-table">
    <thead><tr><th scope="col">{names[face]}</th><th scope="col">热度</th><th scope="col">占比</th><th scope="col" title="占比变化，单位为百分点">1 小时变化</th></tr></thead>
    <tbody>{items.map(item=><tr key={item.id} data-focused={focused===item.id||undefined}>
     <th scope="row"><button type="button" aria-pressed={item.pinned} onClick={item.onSelect}
      onPointerEnter={item.onEnter} onPointerLeave={item.onLeave} onFocus={item.onEnter} onBlur={item.onLeave}>
      <i style={{background:item.color}}/>{item.title}
     </button></th>
     <td>{number(item.value)}</td><td>{item.percent}%</td>
     <td className="analysis-change" data-direction={Math.sign(item.change)}>{item.change===null?'—':
      (item.change>0?'+':'')+item.change.toFixed(1)+' pp'}</td>
    </tr>)}</tbody>
   </table>
  </div>:<p className="field-empty" role="status">{empty||'此刻暂无'+names[face]+'数据'}</p>}
 </section>;
}

export function TopicStage({topic,time,heat,corpus,reduced,tuning,revisionMode,face,onFace,onTuning,live,canRead}){
 const [rootOverride,setRootOverride]=useState(null);
 const [hover,setHover]=useState(null),[pinned,setPinned]=useState({});
 const cloud=face==='cloud',opinion=face==='opinion';
 const [raw,setRaw]=useState(false),[filters,setFilters]=useState({opinion:null,emotion:null});
 const data=useTopicData({topic,time,heat,opinion:cloud?null:filters.opinion,emotion:cloud?null:filters.emotion,
  tuning,live,tab:canRead?(!cloud&&raw?'discussion':face):null});
 const comparisonTime=Math.floor(time/60000)*60000-3600000;
 const comparisonRequest=!cloud&&!raw&&comparisonTime>=topic.bornAt?{topicId:topic.id,at:comparisonTime,revision:revisionMode}:null;
 const comparison=useHeatHistory(comparisonRequest,{revision:heat?.historyRevision});
 const comparisonPoint=comparisonRequest&&comparison.key===new URLSearchParams(comparisonRequest).toString()
  &&comparison.result?.available!==false?comparison.result:null;
 const pastValues=opinion?comparisonPoint?.values?.[topic.id]:comparisonPoint&&groupEmotions(comparisonPoint.emotions?.[topic.id]).map(item=>item.value);
 const pastTotal=pastValues?.reduce((sum,value)=>sum+value,0)??0;
 const values=heat?.values[topic.id]??ZERO;
 const posts=heat?.counts[topic.id]??ZERO;
 const emotionWeights=useMemo(()=>data.emotionRing.map(item=>item.value),[data.emotionRing]);
 const opinionShares=useCompositionShares(values,reduced);
 const emotionShares=useCompositionShares(emotionWeights,reduced);
 const entries=opinion?topic.clusters.map((item,index)=>({...item,value:values[index]??0})).filter(item=>item.title!=='—'):data.emotionRing;
 const total=entries.reduce((sum,item)=>sum+item.value,0);
 const focused=hover??pinned[face];
 const items=entries.map(item=>{
  const index=opinion?topic.clusters.findIndex(cluster=>cluster.id===item.id):data.emotionRing.indexOf(item);
  const ratio=total?100*item.value/total:0;
  return {...item,change:pastTotal&&total?Number((ratio-100*(pastValues[index]??0)/pastTotal).toFixed(1)):null,share:(opinion?opinionShares:emotionShares)[index]??0,
   percent:ratio.toFixed(1),pinned:pinned[face]===item.id,
   onEnter:()=>setHover(item.id),onLeave:()=>setHover(null),
   onSelect:()=>{
    const next=pinned[face]===item.id?null:item.id;
    setPinned(previous=>({...previous,[face]:next}));
    if(raw)setFilters(previous=>({...previous,[face]:next===null?null:opinion?index:next}));
   }};

 });
 const neutralHeat=data.emotionRing.find(item=>item.id==='group:neutral').value;
 const neutralShare=(100*neutralHeat/(total||1)).toFixed(1);
 const leadingWord=useMemo(()=>data.words.reduce((top,word)=>!top||word.value>top.value?word:top,null),[data.words]);
 const root=rootOverride||leadingWord?.word;
 const rootWord=data.words.find(item=>item.word===root);
 const color=index=>topic.clusters[index]?.color||topic.color;
 const wordWindow=data.wordWindow;
 const treeBase=wordWindow&&'/api/topic/'+encodeURIComponent(topic.id)+'/word-tree?'+new URLSearchParams(wordWindow);
 const wordsEmpty=!canRead||corpus?.status==='offline'?'语料源离线':data.wordState==='error'?'暂时无法读取语料':
  data.wordState==='ready'?'这段时间暂无明确关键词':'正在读取语料…';
 const showRaw=value=>{
  if(value){
   const selected=pinned[face];
   setFilters({opinion:opinion&&selected!=null?topic.clusters.findIndex(item=>item.id===selected):null,
    emotion:!opinion?selected??null:null});
  }
  setRaw(value);
 };
 const sharesEmpty=revisionMode==='original'&&heat?.unavailable?'暂无原发布值':total>0?null:'此刻暂无'+names[face]+'数据';
 return <section className="detail-field" aria-label="话题分析" data-reduced={reduced}>
  <div className="field-main">
   <nav className="field-nav" aria-label="基本分析面">
    {FACES.map(id=><button key={id} type="button" aria-pressed={face===id} onClick={()=>{setHover(null);onFace(id);}}>
     <Mark id={id}/><span>{names[id]}</span></button>)}
   </nav>
   <div className="field-visual" key={face}>
    {cloud?<Cloud words={data.words} tuning={tuning} color={color} selected={root} onWord={setRootOverride} empty={wordsEmpty}/>:
     <CompositionRing items={items} title={names[face]+'占比'} focused={focused} empty={sharesEmpty}/>}
   </div>
  </div>
  {cloud?<section key="tree" className="analysis-card" aria-label="词树">
   <header className="analysis-card-head">
    <h2><GitFork size={17}/>词树</h2>
    {rootOverride?<button type="button" onClick={()=>setRootOverride(null)} aria-label="回到最大词" title="回到最大词"><RotateCcw size={15}/></button>:null}
   </header>
   {root&&treeBase?<WordTree root={root} color={color(rootWord?.cluster)} tuning={tuning} fitWidth treeBase={treeBase} onRootChange={setRootOverride}/>:
    <p className="field-empty" role="status">{wordsEmpty}</p>}
  </section>:<AnalysisCard key={face} face={face} items={items} total={total} focused={focused}
   posts={posts.reduce((sum,value)=>sum+value,0)} neutralShare={neutralShare} empty={sharesEmpty}
   raw={raw} onTab={showRaw} discussion={canRead?<Discussion topic={topic} data={data.discussion} state={data.discussionState}
    opinion={filters.opinion} emotion={filters.emotion} sort={tuning.discussionSort||'hot'} windowHours={tuning.discussionWindow||6}
    onOpinion={value=>setFilters(previous=>({...previous,opinion:value}))}
    onEmotion={value=>setFilters(previous=>({...previous,emotion:value}))}
    onSort={value=>onTuning('discussionSort',value)} onLoadMore={data.loadMore} loadingMore={data.loadingMore}
    onWord={word=>{setRootOverride(word);setHover(null);onFace('cloud');}}/>:<p className="field-empty" role="status">语料暂不可用</p>}/>}
 </section>;
}

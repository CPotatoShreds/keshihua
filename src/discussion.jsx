import React,{useMemo} from 'react';
import {EMOTION_GROUPS,emotionCategory} from '../shared/dutir';
import {recordHeat} from '../shared/heat';
import {isWordToken,normalizeWord} from '../shared/corpus';
import {tokenizeChinese} from '../shared/chinese-segmentation';
import {number,formatDateTime} from './live';

function TokenText({record,onWord}){
 const tokens=useMemo(()=>tokenizeChinese(record.text??''),[record.text]);
 return <p className="record-text">{tokens.map((token,index)=>isWordToken(token)
  ?<button key={index} type="button" className="token-link" title="查看前后文" onClick={()=>onWord(normalizeWord(token))}>{token}</button>
  :<span key={index}>{token}</span>)}</p>;
}

function LayerBadge({layer}){
 return <span className={'layer-badge '+layer}>{layer==='post'?'主帖':layer==='comment'?'评论':'回复'}</span>;
}

function Chips({record,topic}){
 const cluster=topic.clusters?.[record.cluster];
 const emotion=emotionCategory(record.emotion);
 const emotionTitle=emotion?.title??topic.emotionTaxonomy?.labels?.[record.emotion];
 return <span className="record-chips">
  {cluster&&<span className="chip opinion-chip" style={{'--chip':cluster.color}}>{cluster.title}</span>}
  {emotionTitle&&<span className="chip emotion-chip" style={{'--chip':emotion?.color??'#8997a1'}}>{emotionTitle}</span>}
 </span>;
}

function HeatScore({record}){
 return <span className="record-metrics" title="该记录的浏览、点赞、转发和发言按统一热度公式折算的累计值">累计热度 {number(recordHeat(record))}</span>;
}

function Metrics({record}){
 const fields=record.layer==='post'?[
  ['views','浏览'],['likes','赞'],['reposts','转发'],['comments','评论']
 ]:record.layer==='comment'?[['likes','赞'],['replies','回复']]:[['likes','赞']];
 const values=fields.filter(([key])=>Number.isFinite(record.metrics?.[key]))
  .map(([key,label])=>`${number(record.metrics[key])} ${label}`);
 return values.length?<span className="record-metrics">{values.join(' · ')}</span>:null;
}

function CommentCard({record,topic,onWord}){
 return <div className="discussion-comment">
  <header>
   <span className="record-author">{record.author}</span>
   <LayerBadge layer={record.layer}/>
   <Chips record={record} topic={topic}/>
   <time>{formatDateTime(record.time)}</time>
   <HeatScore record={record}/>
  </header>
  <TokenText record={record} onWord={onWord}/>
  <Metrics record={record}/>
  {record.replies?.length>0&&<div className="reply-list">{record.replies.map(reply=><div className="discussion-reply" key={reply.id}>
   <header><span className="record-author">{reply.author}</span><LayerBadge layer={reply.layer}/><Chips record={reply} topic={topic}/><time>{formatDateTime(reply.time)}</time><HeatScore record={reply}/></header>
   <TokenText record={reply} onWord={onWord}/>
   <Metrics record={reply}/>
  </div>)}</div>}
  {record.replyTotal>record.replies.length&&<p className="record-more">还有 {record.replyTotal-record.replies.length} 条回复</p>}
 </div>;
}

export function Discussion({topic,data,state,opinion,emotion,sort,onOpinion,onEmotion,onSort,onWord,onLoadMore,loadingMore,windowHours=6}){
 const posts=data?.posts||[];
 return <div className="discussion-panel">
  <div className="discussion-filters">
   <div className="filter-row"><span>观点</span><div className="filter-scroll">
    <button className={opinion===null?'active':''} onClick={()=>onOpinion(null)}>全部</button>
    {topic.clusters.map((cluster,index)=>cluster.title!=='—'&&<button key={cluster.id} className={opinion===index?'active':''} style={{'--chip':cluster.color}} onClick={()=>onOpinion(opinion===index?null:index)}>{cluster.title}</button>)}
   </div></div>
   <div className="filter-row"><span>情绪</span><div className="filter-scroll">
    <button className={emotion===null?'active':''} onClick={()=>onEmotion(null)}>全部</button>
    {EMOTION_GROUPS.map(item=><button key={item.id} className={emotion===item.id?'active':''} style={{'--chip':item.color}} onClick={()=>onEmotion(emotion===item.id?null:item.id)}><i/>{item.title}</button>)}
   </div></div>
   <div className="filter-row"><span>排序</span><div className="filter-scroll">
    <button className={sort==='hot'?'active':''} onClick={()=>onSort('hot')}>累计热度</button>
    <button className={sort==='time'?'active':''} onClick={()=>onSort('time')}>时间</button>
   </div></div>
  </div>
  {state==='loading'&&<p className="discussion-note">正在载入讨论…</p>}
  {state==='error'&&<p className="discussion-note">暂时无法读取语料</p>}
  {state==='ready'&&!posts.length&&<p className="discussion-note">近 {windowHours} 小时没有匹配的讨论。</p>}
  <div className="discussion-list">
   {posts.map(post=><article className="discussion-post" key={post.id}>
    <header>
     <span className="record-author">{post.author}</span>
     <LayerBadge layer={post.layer}/>
     <Chips record={post} topic={topic}/>
     <time>{formatDateTime(post.time)}</time>
     <HeatScore record={post}/>
    </header>
    <TokenText record={post} onWord={onWord}/>
    <Metrics record={post}/>
    {post.comments?.length>0&&<div className="comment-list">{post.comments.map(comment=><CommentCard key={comment.id} record={comment} topic={topic} onWord={onWord}/>)}</div>}
    {post.commentTotal>post.comments.length&&<p className="record-more">还有 {post.commentTotal-post.comments.length} 条评论未展示</p>}
   </article>)}
  </div>
  {data?.next!==null&&data?.next!==undefined&&<button className="discussion-more" disabled={loadingMore} onClick={onLoadMore}>{loadingMore?'载入中…':'加载更多主帖'}</button>}
  {data?.totalPosts>0&&<p className="discussion-note">共 {data.totalPosts} 个匹配主帖 · 近 {windowHours} 小时</p>}
 </div>;
}

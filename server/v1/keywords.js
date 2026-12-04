import {analysisTokens,isDomainTerm} from '../../shared/chinese-segmentation.js';
import {isKeywordToken,normalizeWord} from '../../shared/corpus.js';

const SENTENCE_BOUNDARY=/[。！？；.!?;\r\n]/u;
const MAX_KEYWORDS=40;

export function backgroundTerms(templates){
 return new Set(templates.flatMap(template=>analysisTokens(template.replace(/\$\w+/g,'。').replaceAll('|',''))).filter(isKeywordToken));
}

export function rankKeywords(records,topic,background=new Set()){
 const metadata=[topic?.title,...(topic?.tags??[]),...(topic?.viewpoints??[]).map(item=>item.label)]
  .filter(Boolean).join('。');
 const anchors=new Set(analysisTokens(metadata).filter(isKeywordToken));
 const trusted=word=>anchors.has(word)||isDomainTerm(word)&&!background.has(word);
 const counts=new Map(),duplicates=new Map();
 let hasTopicEvidence=false;

 for(const record of records){
  const byWord=new Set(),withContext=new Set();
  let sentence=[];
  const collect=()=>{
   if(sentence.some(trusted)){
    hasTopicEvidence=true;
    for(const word of sentence)withContext.add(word);
   }
   for(const word of sentence)byWord.add(word);
   sentence=[];
  };
  for(const token of record.tokens){
   if(SENTENCE_BOUNDARY.test(token))collect();
   else if(isKeywordToken(token))sentence.push(token);
  }
  collect();

  const key=normalizeWord(record.text).replace(/\s+/g,'');
  const previous=duplicates.get(key)??0;
  duplicates.set(key,previous+1);
  const weight=(1+Math.max(0,Math.min(50,Number(record.metrics?.likes)||0))/25)/Math.sqrt(previous+1);
  const viewpoint=record.viewpointId??'unlabeled';

  for(const word of byWord){
   if(background.has(word)&&!anchors.has(word))continue;
   const entry=counts.get(word)??{word,value:0,count:0,distinct:0,context:0,clusters:Object.create(null)};
   entry.value+=weight;
   entry.count++;
   if(!previous){
    entry.distinct++;
    if(withContext.has(word))entry.context++;
   }
   entry.clusters[viewpoint]=(entry.clusters[viewpoint]??0)+weight;
   counts.set(word,entry);
  }
 }

 // Keep low-frequency topic terms. Other terms need support from distinct records.
 const ranked=[...counts.values()].filter(entry=>trusted(entry.word)||
  (hasTopicEvidence?entry.context:entry.distinct)>=2)
  .map(entry=>({...entry,value:entry.value*(trusted(entry.word)?1.5:1)}))
  .sort((a,b)=>b.value-a.value||a.word.localeCompare(b.word));
 return ranked.slice(0,MAX_KEYWORDS)
  .map(({word,value,count,clusters})=>({
   word,value:Math.round(value*100)/100,count,clusters,share:Math.round(count/records.length*1000)/10
  }));
}

import {isWordToken} from './corpus.js';

const SENTENCE_END=/^[。！？；.!?;…\r\n]+$/u;

function addContext(root,tokens,index,direction,depth,excluded,example){
 let node=root,level=0;
 for(let i=index+direction;i>=0&&i<tokens.length&&level<depth;i+=direction){
  const token=tokens[i];
  if(SENTENCE_END.test(token))break;
  if(!isWordToken(token)||excluded.has(token)||token===node.token)continue;
  let child=node.children.get(token);
  if(!child){
   child={token,count:0,children:new Map(),example};
   node.children.set(token,child);
  }
  child.count++;
  node=child;
  level++;
 }
}

function prune(root,{minCount,maxBranches,preferred},budget){
 const view=node=>({token:node.token,count:node.count,example:node.example,children:[]});
 const tree=view(root),queue=[[root,tree]];
 const score=node=>node.count*(preferred.has(node.token)?1.6:1);
 for(let i=0;i<queue.length&&budget>0;i++){
  const [node,result]=queue[i];
  const children=[...node.children.values()].filter(child=>child.count>=minCount)
   .sort((a,b)=>score(b)-score(a)||a.token.localeCompare(b.token)).slice(0,Math.min(maxBranches,budget));
  for(const child of children){
   const next=view(child);
   result.children.push(next);
   queue.push([child,next]);
  }
  budget-=children.length;
 }
 return tree;
}

// Each side follows the nearest retained terms within the same sentence.
export function buildWordTree(texts,root,{depth=4,minCount=3,maxBranches=5,maxNodes=60,preferred=new Set(),excluded=[]}={}){
 if(!root)return {root:'',count:0,left:null,right:null};
 const left={token:root,count:0,children:new Map(),example:''};
 const right={...left,children:new Map()},ignored=new Set(excluded);
 for(const text of texts){
  const tokens=text.tokens||[],example=text.text||'';
  for(let i=0;i<tokens.length;i++){
   if(tokens[i]!==root)continue;
   left.count++;
   right.count++;
   if(!left.example)left.example=right.example=example;
   addContext(left,tokens,i,-1,depth,ignored,example);
   addContext(right,tokens,i,1,depth,ignored,example);
  }
 }
 const budget=Math.max(1,Math.floor(maxNodes/2)),options={minCount,maxBranches,preferred};
 return {
  root,count:left.count,
  left:left.count?prune(left,options,budget):null,
  right:right.count?prune(right,options,budget):null
 };
}

export function countTreeNodes(tree){return tree?1+tree.children.reduce((n,c)=>n+countTreeNodes(c),0):0;}

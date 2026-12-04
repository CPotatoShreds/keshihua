import test from 'node:test';
import assert from 'node:assert/strict';
import {analysisTokens,tokenizeChinese} from '../shared/chinese-segmentation.js';
import {isKeywordToken,isWordToken} from '../shared/corpus.js';
import {backgroundTerms,rankKeywords} from '../server/v1/keywords.js';
import {buildWordTree} from '../shared/word-tree.js';

test('word tree keeps four meaningful layers within a sentence and stops at the next sentence',()=>{
 const tokens=['退款','希望','，','凭证','、','住宿','和','交通','与','补偿','。','审核'];
 const records=Array.from({length:3},()=>({tokens,text:tokens.join('')}));
 const {left,right}=buildWordTree(records,'退款');
 assert.equal(left.children.length,0);
 let node=right;
 for(const term of ['凭证','住宿','交通','补偿']){
  assert.equal(node.children.length,1);
  node=node.children[0];
  assert.equal(node.token,term);
 }
 assert.equal(node.children.length,0);
 const stopped=buildWordTree(records,'补偿');
 assert.equal(stopped.right.children.length,0);
});

test('retokenizes Chinese text without losing source characters or splitting domain terms',()=>{
 const text='网友说，售票平台的原路退款已经到账。AI 回复 @ticket https://example.com/a。';
 assert.equal(tokenizeChinese(text).join(''),text);
 assert.deepEqual(analysisTokens(text).filter(isWordToken),['售票平台','原路退款','到账','ai','回复']);
});

test('word tree uses the same lexical segmentation and stops at line breaks',()=>{
 const tokens=analysisTokens('警方核验完整录音与通话记录。\n主办方公告');
 const {right,count}=buildWordTree([{tokens}],'完整录音',{minCount:1});
 assert.equal(count,1);
 assert.deepEqual(right.children.map(child=>child.token),['通话记录']);
 assert.equal(right.children[0].children.length,0);
 const nextLine=buildWordTree([{tokens:analysisTokens('完整录音\n通话记录')}],'完整录音',{minCount:1});
 assert.equal(nextLine.right.children.length,0);
});

test('keyword ranking excludes template filler and unsupported terms without filling a quota',()=>{
 const texts=['仍旧不了，售票平台开放退款。','凭证可以人工登记。','一批人判断使用。','一批人判断使用。',
  '售票平台原路退款。','售票平台已开放退款。','司机休息安排只能等。'];
 const records=texts.slice(0,-1).map(text=>({text,tokens:analysisTokens(text)}));
 const topic={title:'音乐节取消与退票',viewpoints:[{label:'希望售票平台原路退款'}]};
 const words=rankKeywords(records,topic,backgroundTerms(['凭证|可以|使用'])).map(item=>item.word);
 assert.ok(words.includes('售票平台'));
 assert.ok(words.includes('开放退款'));
 assert.ok(words.includes('原路退款'));
 assert.equal(words.includes('凭证'),false);
 assert.equal(words.includes('使用'),false);
 assert.equal(words.includes('仍旧'),false);
 assert.equal(words.includes('司机休息'),false);
 assert.ok(words.length<8);
});

test('the public stop list suppresses connective words and cloud-only filler preserves context',()=>{
 for(const word of ['据此','由此可见','与此同时','来说'])assert.equal(isWordToken(word),false,word);
 for(const word of ['没想到','实话','更有','心里','使用者']){
  assert.equal(isWordToken(word),true,word);
  assert.equal(isKeywordToken(word),false,word);
 }
 for(const word of ['原路退款','差旅补助','夜班','线路','司机'])assert.equal(isKeywordToken(word),true,word);
});

test('a dominant word does not suppress rarer topic terms or repeated contextual terms',()=>{
 const topic={title:'音乐节取消与退票'};
 const texts=[
  ...Array.from({length:18},(_,index)=>`第 ${index+1} 条音乐节通知。`),
  '售票平台公布差旅补助，留存发票。','第二天在售票平台提交发票。',
  '售票平台提示等待核销。','希望确认核销进度。','判断需求、使用、提供。'
 ];
 const records=texts.map(text=>({text,tokens:analysisTokens(text)}));
 const words=rankKeywords(records,topic).map(item=>item.word);
 assert.ok(words.includes('差旅补助'));
 assert.ok(words.includes('发票'));
 assert.ok(!words.includes('判断'));
 assert.ok(!words.includes('使用'));
 assert.ok(!words.includes('核销'));
});

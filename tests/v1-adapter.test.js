import test from 'node:test';
import assert from 'node:assert/strict';
import {
 clusterIndex,
 clusterSlots,
 legacyDiscussion,
 legacyHeatPoint,
 legacyRecord,
 legacyTopic,
 legacyTree,
 legacyValueMap,
 legacyWords
} from '../src/v1-adapter.js';

const TOPIC={
 topicId:'topic-01',
 title:'夜间公交',
 description:'末班车时间',
 status:'active',
 bornAt:1000,
 revision:1,
 viewpoints:[{id:'vp-0',label:'增加班次'},{id:'vp-1',label:'减少班次'}],
 emotionTaxonomy:{id:'dutir',version:'1'},
 tags:['公交']
};

test('v1 topics map to five UI cluster slots with an unlabeled bucket',()=>{
 const topic=legacyTopic(TOPIC,2,5000);
 assert.equal(topic.id,'topic-01');
 assert.equal(topic.topicId,'topic-01');
 assert.equal(topic.clusters.length,5);
 assert.equal(topic.clusters[0].title,'增加班次');
 assert.equal(topic.clusters[1].title,'减少班次');
 assert.equal(topic.clusters[2].title,'未标注');
 assert.equal(topic.archetype,'platform');
 assert.equal(topic.endsAt,5000+86400000);
 assert.equal(clusterIndex(TOPIC,'vp-1'),1);
 assert.equal(clusterIndex(TOPIC,null),2);
 assert.equal(clusterIndex(TOPIC,'unknown'),2);
});

test('v1 value maps place heat and recent publications into the five slots',()=>{
 assert.deepEqual(legacyValueMap(TOPIC,{'vp-0':12,'vp-1':3,unlabeled:5}),[12,3,5,0,0]);
 const point=legacyHeatPoint({viewpoint:{'vp-0':30},viewpointRecent:{'vp-1':2}},TOPIC);
 assert.deepEqual(point.values,[30,0,0,0,0]);
 assert.deepEqual(point.counts,[0,2,0,0,0]);
});

const RECORD={
 recordId:'p-1',
 layer:'post',
 occurredAt:1000,
 viewpointId:'vp-0',
 emotionId:'e05',
 text:'末班车太早',
 metrics:{views:100,likes:2,reposts:1,comments:1},
 contentRevision:1,
 comments:[{
  recordId:'c-1',layer:'comment',parentId:'p-1',occurredAt:1500,viewpointId:'vp-1',emotionId:'e03',text:'同感',
  metrics:{likes:1,replies:1},contentRevision:1,
  replies:[{recordId:'r-1',layer:'reply',parentId:'c-1',occurredAt:1800,viewpointId:'vp-0',emotionId:'e03',text:'查实时',metrics:{likes:0},contentRevision:1}]
 }]
};

test('v1 records map to the legacy nested discussion shape without tokens',()=>{
 const topic=legacyTopic(TOPIC,0,5000);
 const post=legacyRecord(RECORD,topic);
 assert.equal(post.id,'p-1');
 assert.equal(post.cluster,0);
 assert.equal(post.emotion,'e05');
 assert.equal(post.time,1000);
 assert.equal(post.commentTotal,1);
 assert.equal(post.comments.length,1);
 const comment=post.comments[0];
 assert.equal(comment.cluster,1);
 assert.equal(comment.replyTotal,1);
 assert.equal(comment.replies[0].id,'r-1');
 assert.equal(comment.replies[0].cluster,0);
 const page=legacyDiscussion({topicId:'topic-01',posts:[RECORD],nextCursor:'c-9',totalPosts:1,contentEpoch:3,contentVersion:2},topic);
 assert.equal(page.next,'c-9');
 assert.equal(page.contentEpoch,3);
 assert.equal(page.contentVersion,2);
 assert.equal(page.corpus.source,'platform');
});

test('v1 words pick the dominant viewpoint cluster and the tree exposes only words',()=>{
 const topic=legacyTopic(TOPIC,0,5000);
 const response=legacyWords({words:[{word:'班次',value:4,count:2,clusters:{'vp-1':3,'vp-0':1}}],sample:{records:2},contentEpoch:1,contentVersion:1},topic,null);
 assert.equal(response.words[0].cluster,1);
 assert.deepEqual(response.records,[]);
 assert.equal(response.corpus.state,'live');
 const tree=legacyTree({root:'班次',count:3,left:{word:'增加',count:2,children:[{word:'线路',count:1,children:[]}]},right:null,contentEpoch:1,contentVersion:1});
 assert.equal(tree.left.token,'增加');
 assert.equal(tree.left.children[0].token,'线路');
 assert.equal(tree.right,null);
});

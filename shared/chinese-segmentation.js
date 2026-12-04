import {normalizeWord} from './corpus.js';

const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
// Keep common multiword terms together in both the analytics and discussion.
const phrases=`
陆闻舟 北汀音乐节 夜间公交 周末书市 音乐节 跨城出行 气象台 强对流 雷暴大风
主办方 售票平台 票务平台 购票平台 退款窗口 退票流程 开放退款 退款失败 票务热线 检票口 退款到账 原路退款 到账
合并订单 人工登记 处理进度 差旅补助 住宿费用 取消公告 即时退款 赔偿方案
时间线 原始文件 原始材料 聊天记录 通话记录 通话时长 工作室 聊天截屏
员工发声 独立调查 独立记者 警方通报 侦查结果 公开材料 原始公告 证人证言 原始录音 完整录音 行车记录仪
限制人身自由 限制他人自由 执行逮捕 检察机关 刑事拘留 司法程序 当事人
深夜公交 末班车 夜班 延长运营 夜间服务 司机休息 司机 排班 班次 线路 夜归 夜归人 换乘 发车间隔 运营时段 调整班次 末班地铁
夜间照明 江边步道 老旧小区 充电桩 充电设施 社区食堂 共享厨房
无人配送车 公交线路图 周边交通 免费饮水点 菜市场 暴雨橙色预警
公共设施 淡季优惠 预约系统 设备维修 演出阵容 消费券 小剧场
`.trim().split(/\s+/).sort((a,b)=>b.length-a.length);
const phraseSet=new Set(phrases);
export const isDomainTerm=word=>phraseSet.has(word);
const protectedSpans=new RegExp([
 String.raw`https?:\/\/[^\s<>"，。！？；、）】]+`,
 String.raw`[@＠][\p{L}\p{N}_-]{1,32}`,
 ...phrases.filter(term=>term.length>=3||term==='到账')
].join('|'),'gu');

export function tokenizeChinese(text){
 const tokens=[];
 function addSegment(part){
  for(const {segment} of segmenter.segment(part))tokens.push(segment);
 }
 let end=0;
 for(const match of text.matchAll(protectedSpans)){
  addSegment(text.slice(end,match.index));
  tokens.push(match[0]);
  end=match.index+match[0].length;
 }
 addSegment(text.slice(end));
 return tokens;
}

export function analysisTokens(text){
 return tokenizeChinese(text).map(normalizeWord);
}

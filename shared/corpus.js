import chineseStopwords from 'stopwords-zh' with {type:'json'};

const discussionStopwords=`
里
条 次
我的 你的 他的 她的 我有 你有
这里面 如今 原来 其实
不会 不能 不要 没有 并不
应该 可能 必须 需要 仍然 依然 已经 正在 继续 之后 之前 以后 目前 最近 现在
后续 接下来 是否 无法 当时 此前 近日 一直 经常 越来越
非常 特别 确实 真的 有点 很多 不少 更多 最多 至少 几乎 基本 大概 左右
一点 一下 一次 一起 一定 总是 刚刚 出现 过来 后面 下去 先来
同意 同感 赞同 听说 看到 看看 觉得 认为 期待 感觉 表达 态度 关注 观察 看法
提到 问题 方面 情况 信息 事情 内容 消息 关键 相关 执行方 参与者 相关方 当事
这种 这件事 这条消息 一件事 普通人 一部分 有人 网友 市民 居民
说实话 说到底 我个人 个人 不是说 说法 回应 说明 听起来 看起来
希望 愿意 关心 值得 尽快 清楚 明白 不够 完整 具体 明显 认真 执行 落地
安排 进行 讨论 评论 评论区 发言 补充 方向 细节 角度 部分 比较
重要 变化 影响 感受 压力 问号 解释 支持 行动 负责 时间 时刻 进展 进一步 跟进
开放 使用 提供 提交 不了 不上 别只 每批 两晚 付钱 需求 资源 实在 落实 涉及 一步 一批 代表 判断 受益 承担 保持
公布 发布 正式 表态 下来 一份 查到 落到 的是 都要 先把 身边 这几天 都很 普通 要紧 过去 解决 明确 参与 说清楚
转发 分享 点赞 热搜 热议 更新 关注度 此事 单看 倾向 挺好 挺难 观望 持续
the and for are that this with from have has were was you your they them their into over
`.trim().split(/\s+/);

const stopWords=new Set([...chineseStopwords,...discussionStopwords].map(normalizeWord));

// These words can be useful in context in the word tree, but describe little on their own.
const cloudStopWords=new Set(`
没想到 没法 更有 心里 实话 别把 到底 道理 信心 模糊 表述 使用者 复制
大伙 这下 这回 我看 点子 眼里 而论 拉扯 难得 有利 看得出来 有点儿
收到 收藏 获得 方便 解决不了 查不到 对不上
`.trim().split(/\s+/));

export function normalizeWord(token){
 return token.normalize('NFKC').toLowerCase();
}

export function isWordToken(token){
 return typeof token==='string'&&token.length>=2&&token.length<=18&&
  /^\p{L}[\p{L}\p{N}]*$/u.test(token)&&!stopWords.has(normalizeWord(token));
}

export function isKeywordToken(token){
 return isWordToken(token)&&!cloudStopWords.has(normalizeWord(token));
}

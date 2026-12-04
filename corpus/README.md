# 模拟平台与七天语料

模拟平台按 v1 契约提供快照、SSE、分页回放和授权讨论。游标索引、原始事件和讨论全文保存在模拟平台侧。观潮使用自己的 SQLite 提供已确认的展示历史。

交付归档 `corpus/out/v1-7d-delivery` 从固定种子生成 114 个互不重复的虚构事件标题。每种事件有自己的观点和词汇，主帖、评论和回复用不同句式，讨论内容和去重 ID 分开生成。主帖出现频率先升后降，评论与回复集中在父帖后的几小时。话题活跃窗口最长 22 小时，随后由热度半衰期决定退场速度。模拟的浏览、点赞和转发量的基准为初版故事语料的 12 倍，事件增量和讨论页累计量采用同一口径。旧归档可通过 `--dir` 单独访问，各自使用匹配的状态目录。七天回放和 Node 演示共用相同的交付归档。

## 本地运行

仓库根目录的 [启动说明](../README.md) 提供七天语料的构建和一键演示命令。独立联调可启动模拟平台：

```bash
npm run corpus:serve:v1 -- --start-at 2026-12-01T00:00:00Z
```

默认监听 `127.0.0.1:5400`，本地 token 为 `demo`。`--start-at` 接受 UTC 时间或 Unix 毫秒，首个 SSE 订阅之前冻结时钟，供观潮预跑。用自建小样本时，请同时为观潮设置独立的 `GUANCHAO_STATE_DIR`：

```bash
npm run corpus:build:v1 -- --seed v1 --start 1795910400000 --days 1 --total 20000 --topics 12 --out corpus/out/v1-test
npm run corpus:serve:v1 -- --dir corpus/out/v1-test
```

## 文件与控制

- `manifest.json` 存放语料时间窗、话题、能力和校验数据。默认归档每 30 秒写入一个确认水位。
- `events/part-000.ndjson` 与 `events/index.bin` 保存原始事件及索引。索引每条 20 字节，记录偏移、长度和时间。生成器逐话题写临时分片并归并，播放时按游标从磁盘读取。
- `discussion/<topicId>.ndjson` 是平台侧正文与分词。Node 经授权接口查询。Sites 构建只导出该合成归档内仍可见的记录。
- 本地 `POST /control` 支持暂停、倍速、重复投递、游标过期、跳转、撤回和更正。运行中跳转会开启新流世代。要演示某日首次打开并保有此前历史，使用启动参数 `--start-at`。

```bash
node scripts/v1-verify.mjs --dir corpus/out/v1-7d-delivery --sample 2000
npm run test:contract:v1 -- --url http://127.0.0.1:5400 --token demo
```

## 事件链演示

生成至少 8 个话题时，归档包含「艺人陆闻舟涉案风波」与「北汀音乐节取消与退票」两条虚构事件链。各阶段的原始帖、观点比例和情绪分布随事件变化。

```powershell
npm run build
node corpus/v1/build.js --start 1795910400000 --days 1 --topics 14 --total 14000 --out corpus/out/v1-story-preview
npm run demo:v1 -- --dir corpus/out/v1-story-preview --port 5317 --start-at 2026-11-29T11:05:00Z
```

打开 [艺人话题](http://127.0.0.1:5317/?topic=topic-004) 或 [音乐节话题](http://127.0.0.1:5317/?topic=topic-007)。

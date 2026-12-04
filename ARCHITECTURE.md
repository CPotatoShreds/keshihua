# 观潮架构

Node 负责摄取、授权查询和历史计算。React 前端复用同一套图表与交互，在运行时通过 Node API 或 Sites 回放数据读取同形结果。

```text
平台适配层或模拟源
  ├─ 快照、回放、SSE → server/v1/ingest → SQLite 工作线程
  │                                      ↓
  └─ 授权讨论 → server/v1/content → server/v1/public-api → 浏览器
                                           ↓
                              七天合成数据构建 → Sites 静态资源
```

## 前端

- `src/main.jsx` 组装总览、路由式话题切换、共享时间轴与播放器。话题深链使用 `?topic=<id>`。
- `src/live.js` 接收快照和 SSE，管理确认时间、手动回看和视口。Sites 模式按模拟时钟播放，超过终点时环回。
- `src/charts.jsx` 绘制气泡、堆叠面积图和事件书签。`bubble-world.js` 和 `useBubbleLayout.js` 管理视图和布局。气泡融合作为总览交互保留。
- `src/topic-page.jsx` 与 `src/topic-stage.jsx` 按分析面组织词云、厚环、词树和原文。用户可保存讨论排序与历史修订偏好。
- `src/api-fetch.js` 是数据入口。Node 使用同源 HTTP 和 SSE，Sites 构建加载 `src/site-replay.js`，按需解压静态 JSON。播放、缩放与拖动逻辑复用同一套 UI。

## 后端与存储

- `server/v1/transport.js` 和 `shared/v1` 定义源协议、校验与 SSE 解析。
- `server/v1/ingest.js` 管理连接、批次、游标和恢复。提交 SQLite 后才对外更新已确认边界。
- `store-client.js`、`store-worker.js` 和 `store-ops.js` 将 DB 操作移到工作线程。模型投影由 `model.js` 实现。范围预览和总览入场分别由 `overview-preview.js` 和 `overview-rank.js` 维护。
- `content.js` 从上游读取当前授权的正文。共享中文分词与停用词位于 `shared`，`keywords.js` 负责词云关键词评分。内容失效会通知浏览器更新。
- `app.js` 提供静态前端、HTTP 与下游 SSE。`public-api.js` 组装浏览器数据，由 `src/v1-adapter.js` 统一字段映射。外部接入契约与浏览器接口见 [接口说明](V1-CONTRACT.md)。

## 两种部署

Node 服务可连接真实平台或 `corpus/v1` 模拟源。每个进程使用独立状态目录并保留最近七天已确认历史。真实适配层掉线造成的历史缺口会显式保留。

`scripts/build-site-replay.mjs` 仅消费本仓库的合成归档，临时启动模拟源和 Node，等终点确认后导出总览日级分片、话题原发布与最新修订样本、事件和合成讨论。临时 SQLite 在导出结束后关闭并清理。Sites 仅托管 `dist/client`。浏览器使用总览整周图和日内样本，选题时读取相应的数据文件。历史回放的读数可以插值，Node 秒点接口保留精确统计。

`corpus/out`、`server/.data`、`dist` 和依赖目录是可再生或运行时文件，不随 Git 交付。

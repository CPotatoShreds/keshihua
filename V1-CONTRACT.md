# 观潮 v1 接口实施说明

本文补齐 [数据与历史说明](DATA.md) 的首版传输形状和联调约定。平台或模拟源实现 `/v1/*`，观潮独立服务对浏览器提供 `/api/*`。运行方式见 [README](README.md)。

## 平台接口通用规则

- 首版使用 UTF-8 JSON，持续输出使用 SSE。平台接口接收服务端持有的 `Authorization: Bearer <token>`。时间为安全整数形式的 UTC Unix 毫秒。所有 ID 都是字符串，标识在指定源与流世代内稳定。版本号 `contractVersion` 为整数 `1`。
- `cursor` 是平台流位置，客户端按原值传递。源按已定义的顺序提供排在该位置之后的事件。每条逻辑事件占一个稳定游标，重投保留 `eventId`、游标和事件内容。回放和直播都按这个顺序输出，时间上的重排由计算器在确认前完成。
- 共享校验器验证请求边界、响应结构、字段类型、已知事件类别、批次源与世代一致性、游标进度和水位。可增加兼容的可选字段。遇到不支持的版本、未知事件类别、同一 ID 不同内容、回放页停滞或水位倒退时，停止当前摄取，保留上次成功提交的状态并报告原因。

## 源的读取接口

### GET /v1/snapshot

返回一致的话题目录和当前流位置。真实接入以每次读取的 `cursor` 订阅新事件。模拟接入也把这个 `cursor` 作为本次预跑的固定终点，并用可选字段 `simulatedAt` 表示模拟时钟时间。`recovery` 只在启用模拟回放时必需。

```json
{
  "contractVersion": 1,
  "sourceId": "demo",
  "streamId": "demo-run-1",
  "cursor": "c-240",
  "confirmedThrough": 1795910401000,
  "recovery": {
    "earliestAfter": "c-0",
    "earliestEventTime": 1795910400000,
    "originComplete": true,
    "restartAfter": "c-240"
  },
  "capabilities": {
    "metrics": ["views", "likes", "reposts"],
    "discussion": true
  },
  "topics": [
    {
      "topicId": "transit",
      "title": "夜间公交",
      "status": "active",
      "bornAt": 1795910400000,
      "revision": 1,
      "viewpoints": [{"id": "increase", "label": "增加班次"}],
      "milestones": [{"id":"opening","time":1795910400000,"title":"发布公告","kind":"公告","body":"公布调整方案。"}],
      "emotionTaxonomy": {"id": "dutir", "version": "1"}
    }
  ]
}
```

主题可选 `description`、`tags`、`closedAt` 和 `milestones`。节点需提供话题内唯一的 `id`、UTC 毫秒 `time`、`title`、`kind` 和 `body`。节点在进入已确认时间范围后供前端显示。使用仓库内置情绪分类时按分类 ID 和版本解析，平台采用自定义分类时通过 `emotionTaxonomy.labels` 提供稳定 ID 与展示名。展示颜色由观潮根据稳定 ID 分配。未声明的互动类型在界面显示不可用，允许声明空能力列表。冷恢复仅在 `originComplete=true` 时把 `earliestAfter` 当作已知原始起点。空源允许 `confirmedThrough=null`、空目录和可续订的初始游标。

模拟接入的 `restartAfter` 用于游标过期后的新段。它必须可回放，且位于任何已经进入快照位置、发生时间又晚于 `confirmedThrough` 的普通事件之前。在快照边界没有此类事件时，取快照自身的游标。真实接入从当前快照游标订阅，基于实际接通时间开新段。

### GET /v1/replay?after&until&limit

供模拟源预跑和续播，真实适配层可以省略。返回位置区间 `(after, until]` 内的事件，顺序与直播相同。响应固定为 `{contractVersion, sourceId, streamId, events, nextCursor, done}`。调用方固定 `until` 并用上一页 `nextCursor` 后翻。非终页必须返回至少一个事件与新的游标，终页的 `nextCursor` 等于 `until`。当 `after=until` 时返回空终页。首版客户端默认每页 1,000 条，每页读取上限 4 MiB；超限时用更小分页重试，单事件超过限制则报告源契约错误。

### GET /v1/events?after

真实接入直接以最新快照游标开始订阅，模拟接入在预跑到目标游标后开始订阅。接受 `after` 或 `Last-Event-ID`，两者都传时须一致。每条事件的 SSE `id` 必须等于 JSON 内的 `cursor`。JSON 业务帧用 `event: message` 或省略事件名；空闲时平台发送 SSE 注释作为心跳，建议每 5 秒一次，心跳不更新游标。解析器需要处理分块、多行 `data:` 和 CRLF。单帧默认限 256 KiB。

```text
id: c-241
data: {"contractVersion":1,"sourceId":"demo","streamId":"demo-run-1","cursor":"c-241","eventId":"e-241","occurredAt":1795910401300,"publishedAt":1795910401400,"type":"interaction.delta","data":{"topicId":"transit","recordId":"r-25","layer":"post","viewpointId":"increase","emotionId":"e03","metric":"likes","delta":2}}

: heartbeat

```

请求参数无效使用 `400 invalid_request`，凭据无效使用 `401 unauthorized`。世代不符返回 `409 stream_changed`；游标过期返回 `410 cursor_expired`，错误体带当前 `sourceId`、`streamId`、`earliestAfter` 和 `earliestEventTime`。HTTP 头已经发出时，使用 `event: terminal` 和同样的 JSON 错误体，随后结束流。终止帧没有会推进游标的 ID。

### 事件字段与约束

共用字段为 `contractVersion`、`sourceId`、`streamId`、`cursor`、`eventId`、`occurredAt`、`publishedAt`、`type`、`data`。合法 `layer` 为 `post`、`comment`、`reply`，指标为 `views`、`likes`、`reposts`。缺失的观点或情绪用 `null`。在观潮界面分别归入「未标注」观点和「无情绪」。话题修订在同一话题内递增，内容修订在同一记录内递增，指标更正修订在同一源流世代内递增。修订均用正整数。

| 事件 | `data` 及处理 |
| --- | --- |
| `topic.upsert` | 与快照目录项使用相同字段。目录修改按 `topicId` 与 `revision` 追踪，以事件顺序保留历史标签。 |
| `record.published` | `topicId`、`recordId`、`layer`、`parentId`、`viewpointId`、`emotionId`。主帖的父 ID 为 `null`。事件携带标签与结构，正文由讨论端点提供。 |
| `interaction.delta` | `topicId`、`recordId`、`layer`、`viewpointId`、`emotionId`、`metric`、正整数 `delta`。用事件提供的归属计分，浏览分仅计入主帖。 |
| `record.visibility` | `topicId`、`recordId`、`contentRevision`、`visibility`。状态为 `public`、`hidden`、`deleted` 或 `replaced`。触发当前正文与派生内容失效，统计更正由独立事件表达。 |
| `metric.corrected` | `revision`、可选 `originalEventId`、非空 `changes`。每项含 `effectiveAt`、`topicId`、`layer`、`viewpointId`、`emotionId`、`metric` 和带符号的 `delta`；`metric` 另允许 `publications`，用于更正相应层级的发表数和基础分。标签移转可在同一事件中扣除原归属并加到新归属。观潮原子应用，重投只计算一次。 |
| `stream.watermark` | `{confirmedThrough}`。发生时间小于或等于水位的普通统计事件已发送。水位之后抵达且影响已确认范围的统计变动必须使用显式更正。 |

### GET /v1/topics/{topicId}/discussion

接受 `from`、`to`、可选 `viewpointId`、`emotionId`、`sort=time|hot`、`cursor` 和 `limit`。DUTIR 聚合筛选使用 `group:` 前缀及 `joy`、`like`、`anger`、`sorrow`、`fear`、`disgust`、`surprise`、`neutral` 类别 ID。时间窗口两端包含。时间排序按最新在前，热度排序同分按时间降序，最后用稳定 ID 决胜。分页游标绑定话题、窗口、标签和排序。在过滤范围内存在匹配的评论或回复时，可以附带获授权但不在窗口内的祖先用于组树，词分析只使用命中窗口和过滤条件的记录。

响应为 `{topicId, posts, nextCursor, totalPosts?}`。记录含 `recordId`、`parentId`、`layer`、`occurredAt`、`viewpointId`、`emotionId`、`text`、`contentRevision`、可公开的 `metrics` 以及子层 `comments` 或 `replies`。每次读取均执行当前授权，旧讨论游标和历史统计版本继续受撤回约束。未知话题返回 `404 topic_not_found`，游标与筛选不符返回 `400 invalid_cursor`，请求方以当前筛选重新从首页加载。客户端默认 20 个主帖每页，上限 40。

## 观潮面向浏览器的接口

| 入口 | v1 交付形状 |
| --- | --- |
| `GET /api/snapshot` | 返回话题、当前展示帧和 `retentionStart`，历史图表通过历史接口加载。包含 `source`、`streamSeq`、`confirmedThrough`、`coverage`、`historyRevision` 和 `contentEpoch`。浏览器从 `streamSeq` 订阅。 |
| `GET /api/stream?since` | 下游 SSE 使用独立展示游标。每秒检查一次并推送最新合并指标，状态与授权失效使用独立事件。服务端定期发 SSE 心跳注释，连接异常后浏览器交由 EventSource 重连，并收起正文。 |
| `GET /api/heat/history` | 沿用 `at` 或 `from/to` 与 `topicId`，新增 `revision=latest\|original\|<版本号>`。返回请求落点、选中版本、覆盖段及缺口。秒点查询按 `at` 向下取整到秒，只有已确认且在覆盖内时返回精确值。区间按覆盖段分别取点，默认使用最新修订。 |
| `GET /api/heat/series` | 读取单个话题的分段趋势，样本含时间、观点热度、发言数及情绪映射，支持最新与原发布修订。用于详情图和拖动插值。 |
| `GET /api/topic/:id/history` | 查询最近的小时级话题统计。 |
| `GET /api/heat/preview` | 按 `from`、`to` 和 `points` 返回总览所需的分段热度样本。后台随确认边界增量维护样本，历史修订时重建。浏览器拖动时只在同一覆盖段内插值，松手后通过历史接口查询精确秒点。 |
| `GET /api/topic/:id/discussion` | 返回当前授权的讨论分页、`contentEpoch` 和 `contentVersion`。后端映射上游 `recordId` 等字段，保持现有浏览器嵌套讨论形状。 |
| `GET /api/topic/:id/words` | 以窗口、观点与情绪为输入，返回 `{topicId, words, sample, contentEpoch, contentVersion}`。`sample` 为覆盖范围、样本数及截断标志。 |
| `GET /api/topic/:id/word-tree` | 与词云共用筛选，新增 `root`，返回 `{topicId, root, count, left, right, sample, contentEpoch, contentVersion}`。树节点只有词、计数和子节点。 |
| `GET /api/corpus/status` | 保留状态查询入口，v1 返回源模式、连接状态、最近确认时间、恢复进度、覆盖缺口、上报与处理延迟、存储压力、`contentEpoch`。 |

公开的 `coverage` 使用覆盖段列表和缺口列表，段含 `segmentId`、`from`、`to` 及起点是否重置；缺口携带时间范围和原因。缺口时点返回明确不可用状态，保持时间轴可查询。已过期或不存在的指定历史修订返回 `404 revision_unavailable`。正文授权暂不可验证时，讨论与词分析返回 `503 content_unconfirmed`，并使用 `Cache-Control: no-store`。词分析响应中只包含计算结果和样本元信息。

正文请求由服务端核对授权世代与话题内容版本。下游 `invalidate` 事件携带更新后的 `contentEpoch`，浏览器丢弃当前正文和衍生结果，再按当前授权读取。模拟 Sites 回放使用打包后的合成历史资源，浏览器自行读取，部署不使用 SSE。

## 契约测试夹具

共享夹具至少包含两个话题、一条目录更新、三层发表、若干互动、位于秒边界的事件、已确认秒的迟到更正、撤回和两个流世代。相邻日志页应跨过水位，并包含同一事件的重复投递。每个夹具有预期游标、原发布与最新修订的秒点结果、允许展示的记录 ID 和预期错误码。

最小数值用例可在整数秒 `T` 发表一条主帖并产生两次点赞，两个事件带同一观点和情绪。水位确认 `T` 后，初次发布的热度为 `(10 + 2) × 30 = 360`，两种分项各为 360，发表数为 1。随后更正 `T` 的点赞增量为少 1，查询 `T` 时原发布仍为 360，最新版本为 330。更正之后才首次确认 `T+30 分钟` 时，该秒的原发布与最新热度均为 165。

本地契约测试使用固定输入和受控故障。真实适配层用专门的测试源、只读凭据和已知样本，通过 `npm run test:contract:v1 -- --url <测试源地址> --live-only` 校验快照、SSE 和讨论。撤回或重置由测试源安排。模拟源去掉 `--live-only`，同时验证回放及游标交接。

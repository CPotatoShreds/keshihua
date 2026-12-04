# 观潮

面向 PC 浏览器的社媒话题观察台。总览展示话题热度和时间趋势，详情提供词云、词树、观点、八类情绪、事件书签和授权讨论。

| 交付方式 | 页面与数据 | 运行方式 |
| --- | --- | --- |
| Node 服务 | 实时接入、已确认历史、当前授权讨论 | 每个实例连接一个平台源 |
| Node 模拟演示 | 相同界面和接口，重播合成推送事件 | 一条命令启动模拟源和观潮服务 |
| Sites 七天回放 | 同一前端，读取由 Node 计算生成的合成历史 | 仅静态托管，在浏览器中循环播放 |

## 本地演示

使用 Node.js 24。在仓库根目录运行下面的命令。

```bash
npm ci
npm run corpus:build:v1 -- --seed v1 --start 1795910400000 --days 7 --total 700000 --topics 114 --out corpus/out/v1-7d-delivery
npm run build
npm run demo:v1 -- --port 5300 --start-at 2026-12-01T00:00:00Z
```

打开命令输出的地址。示例从北京时间第三天 08:00 开始。模拟源先冻结时钟，观潮处理此前事件并写入 SQLite，再接续直播。命令同时启动模拟源与 Node 服务。也可通过 `--dir` 使用另一个合成归档，通过 `--speed` 改变本地模拟时钟。

## 接入真实平台

构建前端后运行 `npm run start:v1`。一个 Node 进程同源提供静态页面、HTTP API 和 SSE。平台自行运行其推送源或适配层。反向代理须透传 SSE，并关闭响应缓冲。

| 环境变量 | 用途 |
| --- | --- |
| `GUANCHAO_SOURCE_KIND` | 真实平台设为 `platform`，本地模拟设为 `demo`。 |
| `GUANCHAO_SOURCE_URL` | 平台适配层 HTTPS 基址。本地模拟默认 `http://127.0.0.1:5400`。 |
| `GUANCHAO_SOURCE_TOKEN` | 服务端 Bearer 凭据。使用部署环境的机密设置。 |
| `GUANCHAO_STATE_DIR` | 每个来源使用独立的 SQLite 目录。真实平台默认 `server/.data/v1`。 |
| `GUANCHAO_HOST`、`GUANCHAO_PORT` | 默认 `127.0.0.1:5300`。 |
| `GUANCHAO_DATA_BUDGET_BYTES` | 数据库及临时文件的磁盘预算，默认 8 GiB。 |

## Sites 七天回放

运行 `npm run build:site`。首次构建会生成或复用七天合成归档，通过临时 Node 服务回放到最后的确认水位，导出压缩后的数据和前端到 `dist/client`。发布后由浏览器独立播放，默认 96×，每天 15 分钟，整轮 105 分钟。时间轴使用北京时，播完从第一天开始。

站点构建只使用仓库生成的合成数据。真实平台的状态库、凭据和正文没有导出入口。

## 开发与验收

运行 Node 服务后再运行 `npm run dev`，Vite 代理 `/api` 到 `http://127.0.0.1:5300`。后端端口不同可设置 `GUANCHAO_DEV_API_URL`。使用 `npm test` 运行测试，使用 `npm run test:integration:v1` 单独运行端到端测试。

- [最终架构](ARCHITECTURE.md) 说明运行路径、依赖和数据流。
- [前端设计与交互](DESIGN.md) 说明各页面和播放控制。
- [数据、存储与运维口径](DATA.md) 说明计算、历史、版本和授权。
- [平台与浏览器接口契约](V1-CONTRACT.md) 说明端点、字段和错误。
- [模拟源与归档](corpus/README.md) 说明复建、联调和调度。
- [交付验证](VALIDATION.md) 记录通过项和待验收范围。

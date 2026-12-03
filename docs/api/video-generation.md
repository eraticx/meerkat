# 视频生成

在「设置 → 模型」创建视频提供商，选择 MiniMax、Agnes 或 MX-AI，添加并启用该服务商的模型。在视频画布创建视频节点，选择模型、填写提示词并显式提交。首帧可上传 PNG，也可选择项目已有的 PNG 或连接图片节点。[模型配置](model-providers.md#视频模型配置) · [画布 API](video-canvas.md#视频操作)

## 视频模型规格

| 选项          | MiniMax H3                        | Agnes Video 2.5 Flash   |
| ------------- | --------------------------------- | ----------------------- |
| 模型 ID       | `MiniMax-H3`                      | `agnes-video-2.5-flash` |
| 时长          | 4–15 整数秒，默认 5 秒            | 4–12 整数秒，默认 5 秒  |
| 分辨率        | `480P`、`768P`、`2K`，默认 `768P` | 固定 `720P`             |
| 单张 PNG 首帧 | 不超过 24 MiB，宽高比 0.4–2.5     | 小于 15,000,000 字节    |
| 提示词        | 最多 7,000 字符                   | 最多 32,000 字符        |

MX-AI 预设 `Minimax H3` 与 `Minimax H3-768p` 分别使用固定 `1080P` 与 `768P`，时长和首帧限制沿用表中的 MiniMax H3 规格。

首帧宽高各须在 256–5760 像素之间，输出画幅跟随首帧。文生视频支持 `16:9`、`9:16`、`4:3`、`3:4`、`1:1`、`21:9`，默认 `16:9`。每次请求一个视频，模型卡、画布目录与提交预检共用适配器规格。中转 ID 通过模型配置关联内置规格，创建请求使用填写的 `modelId`。中转 API 须兼容所选服务商的请求与响应协议。

MiniMax H3 使用按量付费 API，默认生成音频。`480P` 档位由 RunningHub 提供。[MiniMax 生成指南](https://platform.minimax.io/docs/guides/video-generation.md) · [MiniMax 创建任务](https://platform.minimax.io/docs/api-reference/video-generation-v2-create.md)

## 创建与查询

所选服务商决定视频协议。Base URL 由配置提供，包含服务商要求的版本和代理前缀。适配器在其后追加创建资源，例如 MiniMax 连接 `https://proxy.example.com/api/v2` 使用 `/api/v2/video_generation`。完整创建地址可直接填写。官方直连配置须填写下方对应的版本路径。

### MiniMax H3

Backend 在 Base URL 后追加 `/video_generation` 并发送 Bearer 鉴权的 JSON。默认 API 根地址为 `https://api.minimax.io/v2`。请求使用配置的 `modelId` 作为 `model`，并发送整数 `duration`、`resolution` 和 `ratio`。`content` 包含提示词项。首帧模式再添加 `role: "first_frame"` 的图片项，以 `image_url.url` 直接发送 PNG Data URI，并设置 `ratio: "adaptive"`。

收到 `task_id` 后，Backend 将其保存为私有续查标识，在同一个 Base URL 下通过 `GET /query/video_generation/{task_id}` 查询原任务。返回的任务 ID 须匹配，`task.model` 可回显配置的接口模型 ID 或关联的内置 ID。`task.status` 表示排队、生成、成功、失败或取消。成功后读取 `task.content.url` 并立即下载，排队或生成期间显示阶段，不填写进度百分比。[MiniMax 查询任务](https://platform.minimax.io/docs/api-reference/video-generation-v2-query.md)

### Agnes Flash

Backend 在 Base URL 后追加 `/videos` 并发送 Bearer 鉴权的 JSON。默认 API 根地址为 `https://apihub.agnes-ai.com/v1`。请求以 `seconds` 字符串表达时长，发送 `size: "720P"` 和 `n: 1`。文生使用 `mode: "text"` 和 `aspect_ratio`。首帧使用 `mode: "keyframe"`，将项目 PNG 编成 `first_frame` 的 `data:image/png;base64,…`。首帧请求省略 `aspect_ratio`，图片和文字随创建请求直接发给供应商。[Agnes Flash 接口](https://agnes-ai.com/zh-Hans/docs/agnes-video-25-flash)

收到 `video_id` 后，Backend 持久化私有回执，并通过同源根路径 `GET /agnesapi?video_id=…&model_name=…` 查询，`model_name` 与创建请求中的接口模型 ID 一致。`pending`、`queued` 对应排队，`in_progress` 对应生成，`failed` 对应失败，`completed` 从顶层 `url` 读取结果。进度取顶层 `progress`。

### MX-AI

选择 MX-AI 服务商，默认 Base URL 为 `https://mxzzz.xyz/v1`。用 `POST /v1/videos` 创建时发送接口模型 ID、`prompt`、整数 `duration` 和 `resolution`。文生模式传 `aspect_ratio`，首帧模式通过 `input_reference` 传 PNG Data URI，并提供图片宽高。

Backend 保存 `task_id` 或 `id`，用 `GET /v1/videos/{id}` 查询原任务，完成后用 `GET /v1/videos/{id}/content` 下载 MP4。创建、查询及首次内容请求使用同一 API Key。下载最多跟随三次 HTTPS 重定向，目标限于中转 API 同源地址和已知的 MiniMax CDN，后续请求使用无凭证连接。[MX-AI 视频接口](https://mxzzz.xyz/docs/cli/#视频生成模型-api接口调用请求文档)

## 执行恢复与结果发布

- 每个 `executionId` 最多发送一次创建请求。重复提交相同身份返回原记录。请求发出前可取消。创建阶段收到非 `408` 的 `4xx` 拒绝或供应商明确返回的排队满拒绝（`HTTP 503` 且顶层 JSON `code` 为 `video_queue_full`）时，直接记为失败并释放执行槽。其余创建响应无法确认时，执行进入 `unknown`，执行详情显示已知原因，结束观察可释放项目执行槽。
- 创建失败日志记录执行 ID、协议、创建或回执保存阶段及错误码。传输失败时，`networkPhase=request` 表示未取得可读的 HTTP 响应，`networkPhase=response-body` 表示已收到响应但正文读取中断。已知的 HTTP 状态和底层错误码分别记为 `httpStatus` 和 `transportCode`。MiniMax 创建回执解析失败时，`responseBody` 记录脱敏后的响应正文，按单行日志格式转义，超过 16,384 字符时截断。
- Backend 查询 Agnes 的常规间隔为 2 秒，查询 MiniMax 和 MX-AI 的常规间隔为 10 秒，以首次提交时间起算观察窗口 30 分钟。查询和下载各自针对暂时性错误限次退避，并遵守 `Retry-After`。查询无法确认结果时保留 `unknown`。已确认上游完成后的下载错误记为结果下载失败。
- Backend 重启后核对原模型配置与连接指纹。指纹绑定端点、凭证和接口模型 ID，中转模型也绑定原内置规格。核对成功后在原窗口内继续查询已知任务。未发送的执行在启动时取消。已存在的待发布结果优先核对本地 MP4，必要时从原任务重新下载，沿用已分配的结果和素材 ID。
- MiniMax 和 Agnes 直接通过无凭证 HTTPS 请求读取官方结果域或配置的 API 同源地址。MiniMax CDN 包括 `video-product.cdn.minimax.io`、`cdn.hailuoai.com` 和 `filecdn.minimax.chat`。MP4 下载上限为 128 MiB。Backend 校验容器并原子写入项目素材，成功发布后才更新节点当前视频。画布通过本地素材接口播放及下载 MP4。

画布草稿保存首帧引用和生成参数。执行响应提供本地执行 ID、模型快照和公开进度。凭证、首帧 Data URI 及供应商结果 URL 仅用于对应请求，私有任务回执用于 Backend 续查。[执行表与结果表](../database-schema.md#workflow_node_execution)

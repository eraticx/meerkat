# 视频生成

在「设置 → 模型」创建视频提供商，填写 HTTPS 根地址与 API Key。在模型上选择端点、输入实际模型 ID 并启用。画布按所选模型显示可用参数，用户点击发送后才创建任务。首帧可以上传 PNG、选择已有 PNG 或连接图片节点。[模型配置示例](model-providers.md#视频模型配置) · [画布 API](video-canvas.md#视频操作)

## 模型端点与协议

| `endpointType`          | 创建                              | 查询                                             | 结果读取                                         |
| ----------------------- | --------------------------------- | ------------------------------------------------ | ------------------------------------------------ |
| `openai-videos`（默认） | `POST {baseURL}/videos`           | `GET {baseURL}/videos/{id}`                      | 上游直链，或 `GET {baseURL}/videos/{id}/content` |
| `minimax-h3-videos`     | `POST {baseURL}/video_generation` | `GET {baseURL}/query/video_generation/{task_id}` | `task.content.url`                               |

两个端点共用提供商的连接，创建与查询使用 Bearer 鉴权。Base URL 保留填写的版本与代理前缀。例如接入 `/v1/videos` 时，根地址应包括 `/v1`。也可以直接填写完整的创建地址。模型名称不决定协议，提交失败后不会切换格式或端点再次创建。

## OpenAI Videos 兼容协议

按上游的创建接口文档选择 `videoOptions.format`。两种格式共用创建、查询和下载路径。文生视频使用 `application/json`，每次仅提交所选格式对应的字段。

| 参数格式                           | 时长选项与默认值              | 画布输出选项                                          |
| ---------------------------------- | ----------------------------- | ----------------------------------------------------- |
| 标准尺寸 `seconds-size`            | 初始为 4、8、12 秒，默认 4 秒 | 固定 `size`，默认 `1280x720`                          |
| 分辨率与画幅 `duration-resolution` | 表单初始为 4–15 秒，默认 5 秒 | `resolution` 与 `aspect_ratio`，默认 `720p` 和 `16:9` |

标准尺寸格式发送字符串秒数与像素宽高。初始可选 `1280x720`、`720x1280`、`1792x1024` 和 `1024x1792`。模型支持时还可在设置中选用 `1920x1080`、`1080x1920` 或 `1024x1024`。画布直接取配置的尺寸，不按短边推算像素。

```json
{
  "model": "gateway/video-standard",
  "prompt": "清晨的海面，镜头缓慢向前",
  "seconds": "4",
  "size": "1280x720"
}
```

分辨率与画幅格式发送整数秒数、转为小写的档位与明确的宽高比。设置可选 `480P`、`720P`、`768P`、`1080P` 和 `2K`，初始启用前四档。画幅可选 `16:9`、`9:16`、`4:3`、`3:4`、`1:1` 和 `21:9`。可在模型设置中限制选项并修改默认值。

```json
{
  "model": "gateway/video-relay",
  "prompt": "清晨的海面，镜头缓慢向前",
  "duration": 5,
  "resolution": "720p",
  "aspect_ratio": "16:9"
}
```

有首帧时使用 `multipart/form-data`，沿用当前格式的字段名，普通字段均为文本，`input_reference` 为单个 PNG 文件。标准尺寸模式在提交前将首帧等比缩放到所选 `size`，画幅不同时居中裁切。尺寸已经匹配时直接使用原 PNG。适配后的 PNG 仅用于本次创建请求。分辨率与画幅格式保留所选档位和比例。两种格式接收的首帧原图上限均为 24 MiB，宽高各 256–5760 像素，宽高比 0.4–2.5。具体服务可有更严格的文件或模型限制。

创建回执必须包含可用的 `id`，并保存为私有续查标识。查询返回的 `id` 必须与请求一致。状态按常见取值归一化：排队为 `queued`、`pending`、`submitted`、`waiting`；生成为 `in_progress`、`processing`、`running`、`generating`；成功为 `completed`、`succeeded`、`success`、`done`；失败为 `failed`、`error`、`cancelled`、`canceled`、`expired`、`rejected`。其他取值视为回执无效。`progress` 为 0–100 的数值时显示进度。

成功结果优先使用状态响应中的 HTTPS 直链（`download_url`、`video_url`、`url` 或 `content.url`），缺失时读取 `GET {baseURL}/videos/{id}/content`。下载跟随最多 4 次重定向，只接受 HTTPS 地址，凭证仅发往配置的 API 同源地址。

## MiniMax H3 规格

| 选项          | MiniMax H3                        | MiniMax H3 Highspeed          | MiniMax H3 Lite               |
| ------------- | --------------------------------- | ----------------------------- | ----------------------------- |
| 模型 ID       | `MiniMax-H3`                      | `MiniMax-H3-Highspeed`        | `MiniMax-H3-Lite`             |
| 时长          | 4–15 整数秒，默认 5 秒            | 4–15 整数秒，默认 5 秒        | 4–15 整数秒，默认 5 秒        |
| 分辨率        | `480P`、`768P`、`2K`，默认 `768P` | `480P`、`768P`，默认 `768P`   | `480P`、`768P`，默认 `768P`   |
| 单张 PNG 首帧 | 不超过 24 MiB，宽高比 0.4–2.5     | 不超过 24 MiB，宽高比 0.4–2.5 | 不超过 24 MiB，宽高比 0.4–2.5 |
| 提示词        | 最多 7,000 字符                   | 最多 7,000 字符               | 最多 7,000 字符               |

首帧宽高各须在 256–5760 像素之间，输出画幅跟随首帧。文生视频支持 `16:9`、`9:16`、`4:3`、`3:4`、`1:1`、`21:9`，默认 `16:9`。每次请求一个视频，模型卡、画布目录与提交预检共用适配器规格。中转 ID 通过模型配置关联内置规格，创建请求使用填写的 `modelId`。中转 API 须兼容 MiniMax H3 V2 的请求与响应协议。

MiniMax H3 使用按量付费 API，默认生成音频。`MiniMax-H3` 的 `480P` 档位由 RunningHub 提供，`MiniMax-H3-Highspeed` 和 `MiniMax-H3-Lite` 不支持 `2K`。[MiniMax 生成指南](https://platform.minimax.io/docs/guides/video-generation) · [MiniMax 创建任务](https://platform.minimax.io/docs/api-reference/video-generation-v2-create)

## MiniMax 创建与查询

Backend 使用 Bearer 鉴权发送 `application/json` 请求，将配置的 `modelId` 写入 `model`，并发送整数 `duration`、`resolution` 与 `ratio`。`content` 包含非空 `text` 提示词项。首帧模式再添加 `role: "first_frame"` 的 `image_url` 项，以 `image_url.url` 发送 PNG Data URI，并设置 `ratio: "adaptive"`。

收到 `task_id` 后，Backend 将其保存为私有续查标识，在同一个 Base URL 下查询原任务（同时兼容默认的 `{"task": {...}}` 与 `flat` 平铺格式）。返回的任务 ID 须匹配，`task.model` 可回显配置的接口模型 ID 或关联的内置 ID。`task.status` 表示排队（`queued`）、生成（`running`）、成功（`succeeded`）、失败（`failed`）或取消（`cancelled`）。成功后读取 `task.content.url` 并立即下载，排队或生成期间显示阶段，不填写进度百分比。[MiniMax 查询任务](https://platform.minimax.io/docs/api-reference/video-generation-v2-query)

## 执行恢复与结果发布

- 每个 `executionId` 最多发送一次创建请求。重复提交相同身份返回原记录。请求发出前可取消。创建阶段收到非 `408` 的 `4xx` 拒绝，或上游在响应中明确返回已知的业务错误码时，直接记为失败并释放执行槽。其余创建响应无法确认时，执行进入 `unknown`，执行详情显示已知原因，结束观察可释放项目执行槽。
- 创建失败日志记录执行 ID、协议、创建或回执保存阶段及错误码。传输失败时，`networkPhase=request` 表示未取得可读的 HTTP 响应，`networkPhase=response-body` 表示已收到响应但正文读取中断。已知的 HTTP 状态和底层错误码分别记为 `httpStatus` 和 `transportCode`。创建回执解析失败或上游返回 JSON 业务错误时，记录安全的 `responseReason`（如 `provider_error`、`non_json_content_type`、`invalid_json`、`missing_id`、`missing_task_id`、`invalid_id`、`invalid_task_id`）、受限结构化错误码 `providerErrorCode`（如 `base_resp.status_code` 或 `error.type`/`error.code`）、`contentType` 及缺少任务标识时的安全顶层键名 `responseKeys`，不记录原始响应正文或凭证。
- Backend 查询任务的常规间隔为 10 秒，以首次提交时间起算观察窗口 30 分钟。查询和下载各自针对暂时性错误限次退避，并遵守 `Retry-After`。查询无法确认结果时保留 `unknown`。已确认上游完成后的下载错误记为结果下载失败。
- Backend 重启后核对原模型配置与连接指纹。指纹绑定端点、凭证和接口模型 ID，中转模型也绑定原内置规格。核对成功后在原窗口内继续查询已知任务。未发送的执行在启动时取消。已存在的待发布结果优先核对本地 MP4，必要时从原任务重新下载，沿用已分配的结果和素材 ID。
- MiniMax 下载使用无凭证 HTTPS 请求，限定为配置的 API 同源地址或官方结果域（`video-product.cdn.minimax.io`、`cdn.hailuoai.com`、`filecdn.minimax.chat`）。MP4 下载上限为 128 MiB。Backend 校验容器并原子写入项目素材，成功发布后才更新节点当前视频。画布通过本地素材接口播放及下载 MP4。

画布草稿保存首帧引用和生成参数。执行响应提供本地执行 ID、模型快照和公开进度。凭证、首帧图片字节及供应商结果 URL 仅用于对应请求，私有任务回执用于 Backend 续查。[执行表与结果表](../database-schema.md#workflow_node_execution)

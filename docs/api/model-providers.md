# 模型提供商 API

## 配置职责

提供商保存必填模型类型 `type`、名称、Base URL、可选 API Key 和启用状态；每个模型独立保存 `endpointType`、模型 ID、能力、参数和启用状态。一个提供商只管理同一类型的模型，创建后不能修改类型。不同类型、地址或密钥应分别创建提供商。

| 提供商 `type` | 界面名称 | 可选模型端点                                                               | 新增模型默认端点    |
| ------------- | -------- | -------------------------------------------------------------------------- | ------------------- |
| `chat`        | 文本模型 | `openai-compatible`、`openai-response`、`anthropic`、`google`              | `openai-compatible` |
| `image`       | 图片模型 | `openai-images`                                                            | `openai-images`     |
| `video`       | 视频模型 | `minimax-videos`、`agnes-videos`、`mx-ai-videos`、历史配置 `openai-videos` | 按视频服务商派生    |

支持的模型端点：

| `endpointType`      | 界面名称                 | 用途                            |
| ------------------- | ------------------------ | ------------------------------- |
| `openai-compatible` | OpenAI Chat Completions  | 对话                            |
| `openai-response`   | OpenAI Responses         | 对话，默认 `store: false`       |
| `anthropic`         | Anthropic Messages       | 原生对话，需要提供商 API Key    |
| `google`            | Gemini                   | 原生对话，需要提供商 API Key    |
| `openai-images`     | OpenAI Images            | 图片生成与编辑                  |
| `agnes-videos`      | Agnes Videos             | 文生视频与单 PNG 首帧生成       |
| `minimax-videos`    | MiniMax Videos           | 文生视频与单 PNG 首帧生成       |
| `mx-ai-videos`      | MX-AI Videos             | MX-AI 文生视频与单 PNG 首帧生成 |
| `openai-videos`     | OpenAI-compatible Videos | 旧配置读取和编辑                |

提供商填写 API 根地址。路径和鉴权方式由端点适配器处理。图片端点也接受完整的 `/images/generations` 或 `/images/edits` 地址。视频服务商决定请求、查询和下载协议。Base URL 提供访问地址，保留用户填写的版本与代理前缀。MiniMax 追加 `/video_generation`，Agnes 和 MX-AI 追加 `/videos`。已填写的完整创建地址直接使用。

配置持久化到当前环境数据根目录的 `meerkat.json`。提供商与模型都有稳定的内部 ID；模型 ID 为 16 个小写十六进制字符。请求路径中的模型 ID 指内部配置 ID，请求体中的 `modelId` 指上游模型 ID。

## 提供商资源

- `GET /api/model-providers`：返回 `{ providers, lastUsedModel }`，不暴露密钥。
- `GET /api/model-providers/:providerId`：返回 `{ provider }`，仅编辑时读取；已配置密钥时 `credential` 额外包含 `apiKey`。
- `POST /api/model-providers`：新增，返回 `201 { provider }`。
- `PATCH /api/model-providers/:providerId`：编辑，返回 `{ provider }`。
- `DELETE /api/model-providers/:providerId`：删除提供商及其模型，返回 `204`，同时清除匹配的最近使用和快速模型引用。

新增请求：

```json
{
  "type": "chat",
  "name": "Local Gateway",
  "credential": {
    "baseURL": "http://127.0.0.1:11434/v1"
  },
  "enabled": true
}
```

编辑请求不包含 `type`，提交该字段会被拒绝；其余字段与新增一致。`baseURL` 必填；`apiKey` 省略时保留原值，字符串替换，`null` 清除。如果提供商已有 Anthropic 或 Gemini 模型，则不能清除其必需的 API Key。`credential` 不接受 `type`。

列表中的提供商示例：

```json
{
  "id": "00000000000040008000000000000000",
  "type": "chat",
  "name": "Local Gateway",
  "credential": {
    "baseURL": "http://127.0.0.1:11434/v1",
    "hasApiKey": false
  },
  "models": [
    {
      "id": "0000000000000001",
      "endpointType": "openai-compatible",
      "type": "chat",
      "source": "custom",
      "modelId": "local-model",
      "label": "local-model",
      "capabilities": ["tools"],
      "thinkingLevels": [],
      "parameters": {},
      "enabled": true
    }
  ],
  "enabled": true
}
```

## 模型配置资源

- `GET /api/model-providers/:providerId/models`：返回 `{ models }`，字段与提供商列表一致。
- `POST /api/model-providers/:providerId/models`：新增，返回 `201 { model }`。
- `PATCH /api/model-providers/:providerId/models/:modelId`：替换模型配置，返回 `{ model }`。
- `DELETE /api/model-providers/:providerId/models/:modelId`：删除，返回 `204`，同时清除匹配的最近使用和快速模型引用。

自定义对话模型：

```json
{
  "source": "custom",
  "endpointType": "openai-compatible",
  "modelId": "local-model",
  "contextLength": 128000,
  "capabilities": ["vision", "tools"],
  "thinkingLevels": ["off", "low", "medium", "high"],
  "parameters": { "maxOutputTokens": 4096 },
  "enabled": true
}
```

`thinkingLevels` 决定可选择的思考等级，空数组表示关闭该菜单；Anthropic 可额外提交 `thinkingMode: "adaptive" | "budget"`。模型卡和思考预填依所选端点读取，切换端点后应重新填写适用参数。自动压缩要求当前模型配置明确提供 `contextLength`；自定义模型未填写时不会自动压缩，适配器用于请求的通用上下文默认值不视为已配置长度，手动压缩仍然可用。

全局“模型设置 → 长会话压缩”控制自动压缩触发比例，默认 80%，允许整数 50%–95%。Backend 按当前模型的显式上下文长度换算 Pi `reserveTokens`；已加载会话在下一次压缩判断时采用新比例，不中断当前回复或已经开始的压缩。Pi 的压缩启用设置与近期上下文保留量继续生效，不增加摘要专属输出上限。接口见[长会话压缩设置](session-compaction-settings.md)。

目录模型提交 `source: "catalog"`、`endpointType`、`cardId` 和可选参数、思考设置、启用状态；Backend 按该端点的模型卡校验。自定义模型按相同端点的 `customParameterSchema` 校验。

仅 `openai-response` 端点支持 `parameters.reasoningSummary`，对应新增或编辑模型时「可用思考等级」下方的「推理摘要」。`"off"`（关闭，缺省值）不向上游发送 `reasoning.summary`，不改变推理强度；`"auto"`（自动）沿用 Pi 为启用推理的请求发送 `reasoning.summary: "auto"` 的行为。未配置该参数的旧模型也按关闭处理。设置只影响后续请求，不修改已保存的摘要；兼容端点主动返回的推理内容仍按原规则展示。

OpenAI 图片模型可手动填写服务商提供的模型 ID，也可从已获取的上游 ID 中选择。以下请求添加 GPT Image 2.6 Flare，画布尺寸自动继承模型预设。

```json
{
  "source": "custom",
  "endpointType": "openai-images",
  "modelId": "gpt-image-2.6-flare",
  "enabled": true
}
```

为 Agnes 提供商添加代理模型时，可提交内置规格关联。

```json
{
  "source": "custom",
  "endpointType": "openai-images",
  "modelId": "your-image-model",
  "imageProfileId": "agnes-image-2.5-flash",
  "imageCapabilities": ["text-to-image", "image-to-image", "image-edit"],
  "enabled": true
}
```

图片提供商通过 `imageProvider` 选择 Agnes（`agnes`）或 OpenAI（`openai`）。实际请求使用配置中的 `modelId`，保留命名空间。OpenAI 适配器按模型 ID 确定本地规格，未知 ID 使用 GPT Image 通用能力和输出选项。Agnes 可选择内置模型，也可通过 `imageProfileId` 关联代理模型的规格。

非空 `imageProfileId` 仅供 Agnes 配置使用。已保存的 OpenAI 规格关联可用于执行和历史重试。编辑同一模型时省略该字段会沿用旧关联，传入 `null` 可解除关联。

`imageSizes` 保存每个图片模型手动覆盖的像素尺寸列表，最多 32 项，按填写顺序保存和返回。API 使用正整数宽高组成的 `WIDTHxHEIGHT` 字符串。后端拒绝重复项和不符合适配器规格的尺寸。编辑同一模型时省略会保留已保存的覆盖，传入 `[]` 恢复模型预设。切换图片服务商时，已保存尺寸须符合目标适配器规格。

GPT Image 2.6 Flare 和 Sunburst 的画布尺寸预设由 OpenAI 适配器提供。有网关使用 `gpt-image-2.6` 作为模型 ID 时，该配置也继承同一套尺寸，请求继续使用网关提供的 ID。新增和编辑图片模型时，统一使用只读规格卡展示支持能力和输出选项。Agnes 展示比例与档位。GPT Image 模型卡中的尺寸和清晰度会一同展示，已有覆盖列表作为已保存的画布尺寸显示。未匹配模型卡的 OpenAI 兼容 ID 展示适配器的通用规格，实际支持以服务商为准。画布的选项和旧草稿兼容规则见[视频画布 API](video-canvas.md#输出规格)。

`imageCapabilities` 声明文生图（`text-to-image`）、参考生成（`image-to-image`）或原图编辑（`image-edit`）。提交数组时须包含 1–3 项互异且受适配器规格支持的能力。新增省略时使用适配器默认能力。编辑同一模型时省略该字段，Agnes 沿用原声明并校验，OpenAI 沿用仍有效的能力，没有可沿用项时使用默认能力。

设置响应中的 `imageCapabilities` 返回已保存声明和适配器规格的交集。旧配置失去全部有效能力时，设置仍返回该模型及空数组，供用户修正。画布和聊天目录仅列出已启用且有有效能力的模型。适配器依据调用操作确定请求端点、编码和参数，目录描述的是本地实现和配置允许的范围。详见[图片生成](image-generation.md)。

角色多视图和分镜参考图生成使用图生图，不自动替换为 Edits。主图生成后作为后续视图参考的任务，会在首次付费调用前检查完整序列需要的文生图、图生图能力。能力不足时明确拒绝，不去掉参考图或换接口补调。

图片和视频模型不接受对话能力、思考或 Token 参数；视频模型不接受图片编辑设置。响应中的模型 `type` 由端点派生，并与所属提供商类型一致：图片为 `image`，视频为 `video`，其余为 `chat`。文本选择器、快速模型、图片和视频目录及执行入口均按提供商与模型类型隔离。图片调用与保存见[图片生成](image-generation.md)。

同一提供商下以“端点类型 + 上游模型 ID”判断重复，允许同一个 ID 分别使用 Chat Completions、Responses 等端点。编辑模型只能更改为提供商类型内的端点，跨类型请求返回 `400 INVALID_REQUEST`；省略 `enabled` 保留原值，同一端点和模型目标下省略参数、思考设置时保留原值。切换端点不继承旧端点的省略参数。

禁用提供商或模型会清除匹配的最近使用引用；删除提供商或模型同时清除匹配的快速模型引用。已经开始的调用持有自己的配置快照，不受后续编辑、禁用或删除影响。

## 视频模型配置

新建视频提供商时填写 `type: "video"`、`videoProvider`、名称及连接。设置按服务商填充默认地址，Backend 校验 HTTPS 地址和 API Key。列表响应返回 `videoProvider`。

| `videoProvider` | 默认 Base URL                    | 模型 ID                         | 派生端点         |
| --------------- | -------------------------------- | ------------------------------- | ---------------- |
| `minimax`       | `https://api.minimax.io/v2`      | `MiniMax-H3`                    | `minimax-videos` |
| `agnes`         | `https://apihub.agnes-ai.com/v1` | `agnes-video-2.5-flash`         | `agnes-videos`   |
| `mx-ai`         | `https://mxzzz.xyz/v1`           | `Minimax H3`、`Minimax H3-768p` | `mx-ai-videos`   |

在模型设置中可使用预填 ID，也可将「接口模型 ID」改为服务商给出的 ID。模型规格卡决定画布的模式、时长、分辨率和首帧限制。使用 MX-AI 视频协议时，在提供商设置中选择 MX-AI，填写网关给出的 Base URL、API Key 和接口模型 ID。

新增时提交 `source: "custom"` 与实际 `modelId`。使用中转 ID 时，`videoProfileId` 关联当前服务商的内置规格，例如下面的 MiniMax 配置。直接填写官方 ID 时可省略 `videoProfileId`。

```json
{
  "source": "custom",
  "modelId": "gateway/minimax-h3",
  "videoProfileId": "MiniMax-H3"
}
```

编辑同一接口模型 ID 时，省略 `videoProfileId` 会保留原关联，传入 `null` 会解除关联，此时 `modelId` 须为内置 ID。更换为新中转 ID 时提交对应的 `videoProfileId`。显式提交 `endpointType` 时须与服务商匹配。画布列出已启用提供商下的已启用视频模型，已有 `openai-videos` 配置可读取和编辑。[视频规格和任务协议](video-generation.md)

## 模型卡与思考预填

```text
GET /api/model-providers/:providerId/model-cards?endpointType=anthropic
GET /api/model-providers/:providerId/thinking-metadata?endpointType=anthropic&modelId=claude-sonnet-4-6
```

`endpointType` 必填，且必须属于提供商类型；跨类型访问模型卡或思考预填接口返回 `400 INVALID_REQUEST`。模型卡接口按 `modelType` 区分响应结构，各分类仅包含自身字段：

- 文本：`{ modelType: "chat", cards, customParameterSchema }`。Anthropic 提供内置对话模型卡；其他对话端点返回空卡片目录和自定义参数约束。
- 图片模型卡返回 `{ modelType: "image", imageModels, fallbackSpecification? }`。预设和通用规格来自 `imageProvider` 对应的适配器。模型卡可通过 `defaultCanvasSizes` 提供画布尺寸预设，并通过 `qualities` 提供渲染清晰度选项。OpenAI 兼容模型未匹配预设时，表单用 `fallbackSpecification` 展示通用能力和输出选项。
- 视频返回 `{ modelType: "video", videoModels }`。MiniMax、Agnes 和 MX-AI 返回各自的模型预设，包括生成模式、时长、画幅、输出档位及首帧限制。`resolution` 表示默认分辨率，提供 `resolutions` 时可在画布选择档位。历史 `openai-videos` 配置返回空模型卡列表。

思考预填接口返回 `{ thinkingLevels, thinkingMode? }`，仅依据本地 Pi 元数据及所选端点，不请求上游，不读取已保存模型的覆盖设置。未知模型仍可手动配置。

## 获取上游模型 ID

`GET /api/model-providers/:providerId/available-models`

Backend 使用共享连接请求标准 `GET {baseURL}/models`，并将 `data[].id` 规范化为：

```json
{ "models": [{ "id": "gpt-5" }, { "id": "gpt-5-mini" }] }
```

该操作不依赖模型端点类型。请求设有 15 秒超时和 1 MiB 响应上限，结果不自动保存，也不按模型名称猜测类别、端点或能力；添加时只允许选择当前提供商类型内的端点。API Key 仅在 Backend 到上游的请求中使用。

媒体连接填写完整 `/images/generations`、`/images/edits` 或 `/videos` 地址时，发现接口使用其 API 根地址下的 `/models`。原生 API 或其他服务未提供标准接口时，可手动添加模型 ID。当前不提供独立连接测试。

## 错误与配置版本

| HTTP 状态 | 错误码                     | 说明                                   |
| --------- | -------------------------- | -------------------------------------- |
| `400`     | `INVALID_REQUEST`          | ID、端点、凭证、模型卡、参数或字段无效 |
| `404`     | `MODEL_PROVIDER_NOT_FOUND` | 提供商不存在                           |
| `404`     | `MODEL_NOT_FOUND`          | 模型不存在或不属于指定提供商           |
| `502`     | `MODEL_REQUEST_FAILED`     | 模型发现请求失败或超时                 |

上游原始响应、凭证和内部异常不会进入错误载荷。

首次安装创建 `schemaVersion: 1` 的配置，仅接受当前 v1 结构。每个提供商必须显式声明 `type`，所有下属模型（包括禁用模型）的端点均须与其类型一致。开发阶段的旧配置不自动转换；版本或字段不兼容时保留原文件并报错，不推断类别、拆分提供商或迁移会话和生成任务引用。

无效配置明确报错，不以空配置覆盖；同一 Backend 内的配置更新串行执行。

# Model Providers

`@meerkat/model-providers` 使用 `@earendil-works/pi-ai` 将 OpenAI-compatible、OpenAI Responses、Anthropic 和 Google 配置转换为 Pi `Model` 与 stream 函数。

Backend 的 `SessionModelRuntime` 把启用的 Provider 注册到 Pi `ModelRuntime`。模型卡和自定义模型保存非凭证元数据；API Key 只在 Backend 内解析，不进入 Protocol、会话记录或 Trace。

Backend 共用聊天客户端通过 Pi 的 `identity.userAgent` 将四种聊天协议的文本推理请求默认标识为 `User-Agent: Meerkat`。会话对话、标题生成、提交信息生成和视频提示词优化均使用此客户端。显式请求头和提供商专用归属头仍由 SDK 按原有规则处理；模型发现和图像、视频生成等其他请求不受影响。

`pnpm` 补丁锁定 `@earendil-works/pi-ai@1.10.0`。Pi 的 Google 适配器会在自定义端点的 `gemini-4-neon` 请求中组装同一候选的无 ID 工具调用帧，支持完整参数对象和按顺序发送的 JSON 片段。无法配对或解析的续帧会使本轮结束为模型错误。[补丁文件](../../../patches/@earendil-works__pi-ai@1.10.0.patch)

确认新版 Pi 能解析该端点的工具调用流后，在仓库根目录运行 `pnpm patch-remove @earendil-works/pi-ai@1.10.0`，随 Pi 升级提交补丁删除、`pnpm-workspace.yaml` 和 `pnpm-lock.yaml`。

OpenAI Responses 适配器对 Pi 目录中已知的模型继承 `thinkingLevelMap`，保留不支持关闭推理等约束。模型参数 `reasoningSummary` 默认为 `off`，通过 Pi 的 `onPayload` 仅移除 `reasoning.summary`，保留 `reasoning.effort` 和 `reasoning.encrypted_content` 的既有处理；`auto` 沿用 Pi 默认的摘要行为。

提交信息和会话标题生成使用最低可用推理级别；需要推理时，输出预算同时为推理与最终文本预留空间，不强制发送 `none`。

Pi Message 与 Usage 语义直接贯穿 Session。Provider 包不定义第二套消息、Token 字段、重试状态或执行生命周期。

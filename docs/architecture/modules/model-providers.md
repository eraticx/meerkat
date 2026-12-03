# Model Providers

`@meerkat/model-providers` 使用 `@earendil-works/pi-ai` 将 OpenAI-compatible、OpenAI Responses、Anthropic 和 Google 配置转换为 Pi `Model` 与 stream 函数。

Backend 的 `SessionModelRuntime` 把启用的 Provider 注册到 Pi `ModelRuntime`。模型卡和自定义模型保存非凭证元数据；API Key 只在 Backend 内解析，不进入 Protocol、会话记录或 Trace。

OpenAI Responses 适配器对 Pi 目录中已知的模型继承 `thinkingLevelMap`，保留不支持关闭推理等约束。模型参数 `reasoningSummary` 默认为 `off`，通过 Pi 的 `onPayload` 仅移除 `reasoning.summary`，保留 `reasoning.effort` 和 `reasoning.encrypted_content` 的既有处理；`auto` 沿用 Pi 默认的摘要行为。

提交信息和会话标题生成使用最低可用推理级别；需要推理时，输出预算同时为推理与最终文本预留空间，不强制发送 `none`。

Pi Message 与 Usage 语义直接贯穿 Session。Provider 包不定义第二套消息、Token 字段、重试状态或执行生命周期。

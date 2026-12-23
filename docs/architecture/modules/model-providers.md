# Model Providers

`@meerkat/model-providers` 使用 `@earendil-works/pi-ai` 将 OpenAI-compatible、OpenAI Responses、Anthropic 和 Google 配置转换为 Pi `Model` 与 stream 函数。

Backend 的 `SessionModelRuntime` 把启用的 Provider 注册到 Pi `ModelRuntime`。模型卡和自定义模型保存非凭证元数据；API Key 只在 Backend 内解析，不进入 Protocol、会话记录或 Trace。聊天模型可在本地配置文件中保存 `defaultThinkingLevel`；Backend 在新建或主动切换会话模型时将默认值交给 Pi，不覆盖创建请求里的显式等级或重载时已有的等级记录。

Backend 共用聊天客户端通过 Pi 的 `identity.userAgent` 将四种聊天协议的文本推理请求默认标识为 `User-Agent: Meerkat`。会话对话、标题生成、提交信息生成和视频提示词优化均使用此客户端。显式请求头和提供商专用归属头仍由 SDK 按原有规则处理；模型发现和图像、视频生成等其他请求不受影响。

OpenAI Responses 适配器对 Pi 目录中已知的模型继承 `thinkingLevelMap`，保留不支持关闭推理等约束。模型参数 `reasoningSummary` 默认为 `off`，通过 Pi 的 `onPayload` 仅移除 `reasoning.summary`，保留 `reasoning.effort` 和 `reasoning.encrypted_content` 的既有处理；`auto` 沿用 Pi 默认的摘要行为。

提交信息和会话标题生成使用最低可用推理级别；需要推理时，输出预算同时为推理与最终文本预留空间，不强制发送 `none`。

Pi Message 与 Usage 语义直接贯穿 Session。Provider 包不定义第二套消息、Token 字段、重试状态或执行生命周期。

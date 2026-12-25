# Protocol

`@meerkat/protocol` 是 Desktop 与 Backend 的唯一公共契约，运行时使用 Zod 校验 JSON。

## Pi wire

`pi-wire.ts` 为锁定的 Pi `1.11.0` 维护 JSON-safe schema：Session Header/Entry/Tree、Message/content/Usage、`JsonAgentSessionEvent` 与 RPC Extension UI。

ToolCall 保留可选 `argumentsError`，表示模型参数未形成有效 JSON 对象；Usage 保留可选 `imageOutput`（图片输出 token 拆分数）与 `cost.totalFromProvider`（总费用由提供商实际报告，缺失时仍按目录估算处理）；BashExecutionMessage 保留可选 `fullOutputError`（截断输出未能保存临时文件时的原因）。

公开事件包含 `agent_settled.aborted` 和可选的 `tool_execution_end.durationMs`；Assistant 与 ToolResult Message 也保留可选 `durationMs`，旧消息可以不带该字段。Host 在停止决定与工具终结持久化完成后发布最终取消状态。

Pi 包入口不导出 `toJsonEvent()`，Backend 的唯一 serializer 逐字段复现该版本 JSON/RPC 转换。Protocol 不重命名 token 字段，也不添加 event ID、revision 或 Session ID。

## 产品契约

`session-overview.ts` 定义跨会话概览帧：初始分批 `overview.snapshot`、按会话更新的 `overview.changed`、删除信号 `overview.removed` 以及复用 `SessionNotificationPage` 的 `notifications.page`。`archived` 包括所属项目归档；`invalidatedAt` 是让旧预取失效的提交记录 ID。概览不包含消息正文、工具输入或 Pi 事件。通知扫描水位、会话记录 ID 和 Run 序号各自独立。

产品字段限于 Session 与 Project/Agent/permission/sort order 的关联、附件元数据、HTTP 错误、transport snapshot 和 OpenTelemetry Trace。它们不写入 Pi Message/Event。

`project-changes.ts` 定义回复文件变更的 `custom.response.file_operations` v1 Custom Entry。操作来源接受 `edit/write/bash`，文件类型独立表达新增、修改或删除；可选 `diffUnavailableReason` 区分二进制、文件过大、读取失败和命令快照预算耗尽，可选 `captureTruncated` 标识文件发现达到上限，可选 `lineCountsIncomplete` 标识汇总只包含已知文本行数，即使部分文件或操作不再展示也保留该提示。文件级未知行数保留 `null`。新增字段均可省略，已有 v1 `edit/write` 历史继续可读；记录上限、归属与呈现规则见 [agent-tools](agent-tools.md#回复文件变更记录) 和 [Desktop](desktop.md)。

`backend-log.ts` 定义侧车降级帧及 Desktop 状态快照。`unwritten` 表示当前进程累计未确认完整写入的记录数，`unconfirmed` 是其中已尝试追加的子集。详见[降级通知契约](../runtime-logging.md#stderr-与-desktop-通知)。

Pi 依赖只作为 Protocol 的 devDependency，用于类型一致性检查；Desktop 运行时不加载 `pi-coding-agent`。

# 项目概览

Meerkat 是本地优先的桌面 Coding Agent。Backend 使用 Pi SDK 管理 Agent 循环、Session Entry tree、压缩和分支，捕获公开追加并通过 SQLite 持久化；Desktop 渲染 Pi Entry 和实时事件。完整运行时传输与客户端切换仍在实施，见 [Runtime Spec](../architecture/session-runtime-storage-spec.md#163-实施进度)。

## 核心边界

- SQLite 保存完整 Pi Entry、项目及会话归属、活动叶子、Run、调用、人工审批和附件引用；JSONL 仅用于升级与显式导入导出。
- meerkat.json 保存 Agent、全局命令规则、模型和 MCP 配置。
- 模型性能来自独立观测库的 OTel Span 汇总，不作为业务恢复依据。
- 新增图片保存为附件文件，原生 Entry 保存引用。
- 模型文本立即预览并固定每 1 秒合并落库；工具 partial、消息队列和交互等待对象仅在当前进程持有。
- 重启从完整 Pi Entry 恢复上下文，已提交增量仅供界面 partial；持久人工决定不恢复旧执行许可，工具不自动重放。
- Trace 使用 `sessionId`、`traceId` 和 `spanId`，不参与模型上下文或 Session 恢复。
- [桌面交互式终端](../architecture/modules/desktop.md#本地交互式终端)由用户操作，以本机用户权限运行。终端按工作项目和启动目录分组，同一工作树下切换聊天可继续使用。终端内容不进入 AI 会话。

## 应用

| 模块           | 职责                                                              |
| -------------- | ----------------------------------------------------------------- |
| `apps/backend` | Pi SessionHost、控制面存储、HTTP/SSE、附件和 Trace                |
| `apps/desktop` | Session 列表、Pi Entry/Event 渲染、Extension UI、Trace 和本地终端 |
| `apps/cli`     | 通过 Local Client 管理和观察 Session                              |

## 包

| 模块              | 职责                                      |
| ----------------- | ----------------------------------------- |
| `protocol`        | JSON-safe Pi wire schema 与产品控制面契约 |
| `local-client`    | Session HTTP/SSE 客户端                   |
| `tool-execution`  | Pi Tool、权限决策、分发门禁和收尾契约     |
| `agent-tools`     | 文件、命令、Web、环境和任务工具           |
| `model-providers` | 配置 Provider 并生成 Pi `Model`           |
| `mcp-client`      | MCP transport、发现和 Pi Tool 适配        |

`packages/agent-runtime`、`ToolGateway` 和 Pi 事件投影层已经删除。Session 调度只存在于 Backend 的 `SessionHost`。

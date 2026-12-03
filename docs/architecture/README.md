# 架构文档

1. [系统架构](system-architecture.md)
2. [Backend](modules/backend.md)
3. [Desktop](modules/desktop.md)
4. [Protocol](modules/protocol.md)
5. [Local Client](modules/local-client.md)
6. [Tool Execution](modules/tool-execution.md)
7. [Agent Tools](modules/agent-tools.md)
8. [Model Providers](modules/model-providers.md)
9. [MCP Client](modules/mcp-client.md)
10. [CLI](modules/cli.md)
11. [Pi 文档参考](pi-docs.md)

12. [Trace 与 OpenTelemetry](tracing.md)

架构模块文档描述当前实现，不保留旧兼容架构。

拟实施设计：[Session、Run 与工具调用持久化 Spec](session-runtime-storage-spec.md)，涵盖 SQLite 会话存储、工具控制和持久事件；DDL 维护见 [数据库文档](../database-schema.md)。

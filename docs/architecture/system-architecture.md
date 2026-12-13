# 系统架构

```mermaid
flowchart LR
  Desktop --> LocalClient
  Desktop -->|本地终端 IPC| TerminalManager[Tauri TerminalManager]
  TerminalManager --> PTY[本机 PTY / ConPTY]
  CLI --> LocalClient
  LocalClient --> Protocol
  LocalClient -->|HTTP/SSE| Backend
  Backend --> SessionHost
  SessionHost --> Pi[Pi AgentSession Runtime]
  Pi --> Capture[Public append capture]
  Capture --> SQLite[(SQLite native entries and runtime facts)]
  Backend --> SQLite
  SessionHost --> Tools[Tool Execution]
  Tools --> AgentTools
  Tools --> MCP
  SessionHost --> Models[Model Providers]
```

## 事实归属

| 数据                                        | 事实源                   |
| ------------------------------------------- | ------------------------ |
| Message、Entry、name、model、thinking、tree | SQLite 原生 Pi 记录      |
| streaming message、queue、pending tool      | Pi Runtime 内存          |
| pending Extension UI / 执行许可             | SessionHost 内存         |
| Agent、全局命令权限配置                     | meerkat.json             |
| Project、Run、调用、审批请求及决定          | 业务 SQLite              |
| Session 关联、权限模式、sort order          | SQLite                   |
| 图片字节                                    | 会话附件目录，上传暂存区 |
| attachment 元数据与会话归属                 | 业务 SQLite              |
| 已结束 OTel Span、观察摘要和关联            | 独立 telemetry.sqlite3   |
| 用户终端进程、终端标签和滚动记录            | Tauri 和主 WebView 内存  |

## SessionHost

Backend 的 `SessionRegistry` 确保每个已加载 `sessionId` 只有一个 `SessionHost`。Host 直接拥有 `AgentSessionRuntime`、当前 `AgentSession`、独占 operation、Pi 订阅、Extension UI bridge、审批集合和 Trace collector。

prompt、compact、navigate、fork、delete 和 Entry mutation 互斥。steer、follow-up、逐条撤回待发消息、abort、UI response 和读取可以在活动 prompt 期间执行。Project、Agent、permission 或动态 MCP 工具集合变化时，等待 idle 后重建 Host/Runtime。

## 传输

旧 SSE 先注册 listener，再捕获最近历史页的 snapshot，随后输出 Entry 增量、state 和 live event；队列同时限制帧数及字节。历史和公开事件 JSON 页已直接从 SQLite 按游标读取，不创建 Host。Backend 为公开事件分配 Run seq，并对模型文本固定每 1 秒合并落库，预览立即发布；新的快照水位、持久 SSE、接受回执和客户端位置去重仍待接通。不能将已有落库视为客户端重连已完成，进度见 [Runtime Spec](session-runtime-storage-spec.md#163-实施进度)。

## 崩溃恢复

HTTP 开放前通过活动 Run、未完成调用及 pending 审批索引核对恢复候选；无需补原生记录时直接收口，需要补结果或停止标记时仅创建短期内存 Pi 和捕获器，不创建执行器。根结果按原 Assistant 的尾部子树及持久结果前缀定位，歧义阻止启动，其他分支的持久导航保留。流式增量不进入模型上下文，图片以固定输入和子结果汇总，审批事实不恢复执行许可，副作用不自动重放。常规启动不重复执行全库外键扫描；Schema 变更和升级最终核对仍完整校验。上述重启和分支恢复行为尚未运行验证。

当前版本面向重新安装后的新数据目录。启动在数据根锁内初始化配置，并直接应用从 `0000_initial` 开始的 Drizzle DDL；不提供旧会话、工具、附件或配置数据转换，也不自动清空已有数据。业务库及独立观测库的当前结构见 [DDL 维护文档](../database-schema.md)。

## 安全

- Backend 是 Agent 凭证、工作区文件操作、SQLite 和 Pi Session 的唯一组合根。
- [桌面本地终端](modules/desktop.md#本地交互式终端)由 Tauri 托管。主 WebView 通过 Local Client 确认项目上下文，随后通过专用 IPC 与 PTY 通信。Agent 无终端读写接口，手动命令独立于工具审批、会话撤销及 Trace。
- 工具在 Pi 参数校验后经过 Meerkat 权限 Hook。
- Trace payload 必须 JSON-safe、限长并过滤敏感数据。
- Session 内容只通过 Pi 公共 API 追加或导航；完整捕获后由统一 SQLite 事务提交，不依赖 Pi 私有持久化入口。

## 观测

OTel 负责 Span 生命周期与上下文；Backend 使用独立 Worker 和四表观测库，按需合并活动视图。模型性能来自有保留期的 Trace 汇总，不在业务库保存第二份计量事实；观测故障不决定 Run 或工具恢复。参见 [Trace 与 OpenTelemetry](tracing.md)。

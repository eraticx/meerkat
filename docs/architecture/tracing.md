# Trace 与 OpenTelemetry

Backend 使用 OTel API 1.9.0、SDK 2.12.0，手工适配 Pi 的操作、模型、工具和压缩边界。默认本地采集，不依赖 Collector；不实现 OTLP、全量自动插桩或指标平台。[Backend 运行日志](runtime-logging.md)独立于 Trace 采集，以 Session/Run 标识关联执行诊断。

OTel 定义 Resource、Scope、Span、Event、Link 及生命周期，不规定 SQLite 表结构。以下四表、保留期及队列预算是 Meerkat 的本地工程选择，参考 Keiko 的只读快照与可重建投影方案。

## 采集与所有权

```mermaid
flowchart TD
  Operation[HostOperation / Pi 事件与追加边界] --> Collector[TraceCollector]
  Collector --> SDK[实例独享的 OTel Provider / ALS]
  SDK --> Processor[LocalSpanProcessor]
  Processor --> Memory[有界活动及待提交视图]
  Processor --> Exporter[标准 LocalSpanExporter]
  Exporter --> Worker[独立存储 Worker]
  Worker --> SQLite[(db/telemetry.sqlite3)]
  Memory --> Query[会话 Trace 查询]
  SQLite --> Query
  Query --> Desktop[执行记录侧栏]
```

- Session 生命周期仍属于 `apps/backend/src/session`，`src/telemetry` 只处理观察、存储与查询，不调度 Pi。
- `packages/protocol` 定义无 SDK 依赖的版本化快照和查询 DTO，Desktop 不加载 OTel 或 Backend 实现。
- 每个互斥操作创建新的根 Trace；模型和工具按实际因果关系挂到该根下，Codemode 子工具继承父工具。
- 模型调用在真实 streamFunction 入口开始，在 Pi message_end 记录实际结束时间，等消息追加成功并关联 Entry 后调用 SDK end，结束后不再修改。
- 根 Span、工具 Span 成功时保留标准 `UNSET`；实际失败为 `ERROR`。业务操作结果另存于 `meerkat.operation.outcome`，预期取消为 `interrupted`，不自动等同系统错误。
- Pi 未暴露独立请求边界的重试只记录事件，不推测供应商内部额外 Span。
- 重启后活动视图消失，不重开 Span、不补造结束时间，也不据此驱动业务恢复。

## 独立存储

生产位于 `~/.meerkat/db/telemetry.sqlite3`，开发位于 `~/.meerkat-dev/db/telemetry.sqlite3`。与业务库连接、事务、格式版本及故障隔离；业务实体删除不会级联删除观测历史。

| 表                      | 事实或投影                                     | 约束                                       |
| ----------------------- | ---------------------------------------------- | ------------------------------------------ |
| `telemetry_metadata`    | 格式版本与创建时间                             | 单行、格式版本 1                           |
| `telemetry_span`        | 已结束 Span 的版本化快照及查询列               | `(trace_id, span_id)` 联合主键             |
| `telemetry_trace`       | 可重建摘要                                     | 根 Span 可空；起止范围、数量不代表完整链路 |
| `telemetry_span_entity` | 从可信 Span 属性推导的 Span 与业务实体关联索引 | 仅在观测库内引用 Span                      |

观测库从格式版本 1 开始，仅保留当前建库 DDL。元数据单行、Span kind/status 枚举及 JSON 校验由 Worker 初始化和写入边界执行。不提供历史格式升级；不兼容结构或损坏文件保留原样并降级，不自动清空重建。

Event、Link、Resource 和 instrumentation scope 分别建模、内嵌在有界快照中，不为当前没有独立检索需求的对象增设表。Span 的上下文保留 traceFlags、可选 tracestate 和远端标记。SDK 能提供的丢弃数以及本地类型/容量/敏感值裁剪数分别保存；Span/Event 属性名不再逐项白名单过滤，Resource 元数据仍限于 `service.name`、`service.version` 和 `service.instance.id`。

快照时间及 duration 使用 SDK `[seconds, nanoseconds]`，查询列为派生 `REAL` Unix 毫秒。API 展示 ISO 时间与 `durationMs`，计算耗时使用 SDK/单调时钟，不以两次系统墙钟差值替代。

同一批次内插入新 Span，并更新关联和摘要；重复标识不覆盖已存快照、不增加计数、不刷新首次接收时间。父 Span 和 Link 目标不设外键，允许乱序和缺失；清理后摘要从剩余 Span 重建。

Session 关联的 `entity_scope` 为空串；Entry 与 ToolCall 使用所属 Session ID 作为作用域。关联索引只用于筛选，不作为执行身份、授权依据或 Pi 内容事实源。

## 缓冲与故障

- SDK OnStart/OnEnd 只维护受限内存和入队，不执行 SQLite 或网络 I/O。
- 活动视图最多 1024 个 Span / 8 MiB 序列化数据；单条快照最多 32 KiB。
- 已结束队列最多 2048 个 Span / 8 MiB 序列化数据，包含唯一在途批次；不是 JS 堆内存大小的硬保证。
- 每批最多 128 条，首批等待最多约 1 秒；Exporter 不另设队列或自动重试，Worker 确认事务提交后才报告成功。
- 查询合并活动、队列、在途和落盘记录，按联合标识去重，以持久化结束记录优先，防止提交间隙短暂消失。
- 存储打开限时 5 秒，单个 RPC 限时 3 秒；异常、超时、格式未知或文件损坏时保留原文件并降级，不阻断 Backend ready 或 Pi 操作。
- 查询并发和 Worker RPC 均有限额，写入和关闭保留容量。
- 应用先停止业务，再限时刷新已接纳观察，最后关闭并等待 Worker 退出；不为未结束 Span 生成虚假完成记录。

默认按 Span 首次成功落盘时间保留 7 天，查询立即过滤过期数据。清理每批最多 256 条并让出 Worker；重复写入与迟到的其他 Span 不延长旧记录寿命。不按数据库大小淘汰，不承诺删除后文件立即缩小。

## 数据边界

采集前校验属性值类型和敏感字段，SDK 限额与本地快照预算再次限制属性数量、单值长度与总字节；Span/Event 属性名不再使用白名单，Resource 元数据仍独立限于 `service.name`、`service.version` 和 `service.instance.id`。模型字段使用 `gen_ai.operation.name`、真实外部 `gen_ai.request.model` 与标准输入/输出 token 字段；Pi 缓存输入并入标准输入总量，缓存细分与费用使用 `meerkat.*`。

失败 Trace 保留稳定顶层 `OPERATION_FAILED`，并记录有限阶段、错误类型、经校验的错误代码、Run 标识及 Run 终态提交情况。模型错误事件可提取受限的上游 HTTP 状态、错误码和参数名。Trace 界面直接展示这些摘要，优先保留首次观察到的失败。模型以 `toolUse` 结束但故障发生在工具分发、未观察到工具启动时，模型步骤仍保留原始状态。未知异常不写入原始 message 或堆栈。终态无法确认时，Trace 保留当时的待恢复状态；启动恢复以业务库事实为准，将取消中的 Run 终结为 `cancelled`，其他活动 Run 终结为 `interrupted`，不重放工具，也不修改历史 Trace。

只记录统计、稳定错误分类、受限异常标识和 Pi 引用。不记录提示、思考正文、工具参数/结果、完整路径、凭据、完整堆栈或供应商原始响应。属性值先做类型、长度、容量限制以及敏感键/值清洗；移除属性名白名单不改变调用侧不得传入内容正文或原始异常的边界。正文接口按精确 Entry 或调用身份从 SQLite 读取、限长与脱敏，内容从不回写观察快照。需要完整解码的 Entry 和引用标记先检查 UTF-8 长度，共用单次选择 8 MiB、每批最多 64 条的准入读取器，超出预算明确失败；歧义引用只读结构元数据，不加载两个完整标记再丢弃。内容及输入预览使用同步读视图，仍只缓存当前请求的命中正文。trace-content-preview 在格式化 JSON 前先复制有界投影：最多 1,024 个节点、16 层及 16 KiB 紧凑 JSON，单字符串最多 4,000 字符、键最多 256 字符；凭据、私有路径和图片字节先脱敏，超限整段显示明确的预览省略提示。只有该有界副本参与缩进格式化，最终展示最多 32,000 字符，不先格式化完整对象再截取。以上限制不代表整个 Trace 页或请求级原生正文缓存的总内存上限。

当前本地快照按版本化 DTO 存储，并经过值类型、敏感值和容量约束；Span/Event 属性名不做白名单裁剪，Resource 元数据继续独立过滤。这不是 OTLP JSON，也不承诺保留所有 SDK 原始数据。将来 OTLP 应从 SDK 分出独立标准导出管线，不通过重放 SQLite 创建新 Span。

## 配置与查询

`meerkat.json` v1 可选：

```json
{
  "telemetry": {
    "enabled": true,
    "maxHistoryDays": 7
  }
}
```

字段缺失使用默认值，保留期范围 1–365 天，修改后重启 Backend 生效。关闭采集仍可查询已有记录；关闭且从未建库时空查询不会创建数据库。不读取 `OTEL_EXPORTER_*` 来自动启用远程传输。

会话列表默认 20 条、每条先返回 50 个步骤；后续 Trace 步骤每页最多 100 条。游标绑定 Session/Trace 与排序边界，详见 [Session API](../api/sessions.md)。完整性始终为 `unknown`；模型/工具数量来自全部未过期观察，不随步骤分页改变。

## 会话性能

会话性能直接来自当前会话保留期内的 `pi.model` Trace 样本，不再保存独立产品计量表。`ModelCallMonitor` 仅在普通回复的真实模型流边界计时，将首段延迟与生成耗时交给 `TraceCollector` 写入 Span；输入、输出用量和结束原因沿用 Pi 事件中的实际数据。

查询只累计已结束、已关联 Assistant Entry、结束原因为 `stop`、`length` 或 `toolUse` 的模型 Span。失败、取消、压缩和辅助标题请求不进入统计。首段延迟与速度分别筛选有效样本；速度为同一批有效调用的累计输出 token / 累计生成秒数，无法取得的量保持 null。

快照和 SSE 状态帧在传输边界补充统计，Host 仍同步发布业务状态。统计合并内存中已结束的 Span 与观测库保留期内的记录，按 `(trace_id, span_id)` 去重，不依赖 Trace 列表或步骤分页。存储不可用时退化为当前内存样本，无有效样本返回 null；观测故障不影响 Pi 执行。

采集关闭后仍可查询尚未过期的历史样本，新调用不再增加样本；队列丢弃和到期清理同样会改变统计。这里展示的是当前可用 Trace 样本的性能，不承诺完整的会话累计统计。

`0013_session_telemetry.sql` 曾新建产品计量表，并退役原 `trace_event`、`trace_span`、`trace`；`0020_remove_session_model_call.sql` 删除独立计量表，旧计量不回填为历史 Trace。Pi 历史与其他业务数据保留，开发实现阶段不执行用户数据库升级。

参考：[OTel Trace SDK](https://opentelemetry.io/docs/specs/otel/trace/sdk/)、[OTLP Trace 模型](https://github.com/open-telemetry/opentelemetry-proto/blob/main/opentelemetry/proto/trace/v1/trace.proto)。

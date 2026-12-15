# CLI

`apps/cli` 只通过 `@meerkat/local-client` 访问 Backend，不读取 SQLite、JSONL、Provider 或 Workspace。

```text
sessions
models
new
prompt <session-id>
watch <session-id>
abort <session-id>
compact <session-id>
tree <session-id>
fork <session-id> <entry-id>
name <session-id> <name>
runs <session-id> [--cursor token] [--limit 20] [--json]
run <session-id> <run-id> [--snapshot] [--json]
run-entries <session-id> <run-id> [--after record-id] [--limit 20] [--json]
run-approvals <session-id> <run-id> [--cursor token] [--limit 20] [--json]
run-draft <session-id> <run-id> [--cursor token] [--json]
cancel-run <session-id> <run-id> [--json]
tool-invocations <session-id> <run-id> [--parent id|null] [--cursor token] [--limit 20] [--json]
tool-invocation <session-id> <invocation-id> [--json]
tool-approval <session-id> <approval-id> approve|reject [--json]
run-events <session-id> <run-id> [--after seq] [--limit 100 | --follow] [--json]
session-events <session-id> [--after record-id] [--limit 100 | --follow] [--json]
```

CLI 通过共享客户端订阅会话和 Run 详情流，不发送 `protocol` 参数，也不依赖版本响应头。`watch` 消费 session_snapshot、committed、preview 和 live；文本按响应及偏移去重。CLI 退出只断开订阅；停止活动 Session 必须显式执行 `abort`。

运行时查询命令输出一页 JSON 和可空 `nextCursor`，不隐式遍历全部历史。审批命令只提交明确指定的决定，不自动批准；`watch` 显示持久审批 ID、标题及请求内容。`run --snapshot` 输出控制、水位及各首批数据，正文、审批和草稿使用各自命令续页；草稿游标固定原响应及水位。`run-events` / `session-events` 默认 JSON 分页；`--follow` 切换到持久 SSE，每行一个验证后的快照、committed 或 preview 帧，按最后交付的持久游标重连并遵守 stdout 背压。`--follow` 不与 `--limit` 混用；未给游标时从快照水位追尾，显式 `--after 0` 从头回放。SIGINT/SIGTERM 只结束订阅，不取消 Run。

`prompt --json` 在接受后输出 accepted 回执及真实 RunHandle。handled 或 queued 回执直接结束本次提交，不等待尚未创建的 Run。prompt 订阅当前持久流，并按回执 Run 身份等待终态事件。

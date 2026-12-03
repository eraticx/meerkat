# 会话任务组

任务组表达一个可以跨消息、跨 Run 推进的目标。当前状态保存于 `session_task_group`；会话加载、模型请求、`todoread` 和前端快照直接查询该表，不扫描工具结果 `details`。没有记录即没有任务，不兼容或回填旧匿名列表。

## 身份与状态

- `id` 是内部整数自增主键，不进入接口、工具参数或状态记录。
- `(session_id, group_id)` 唯一定位业务任务组，接口字段为 `groupId`。
- 组状态为 `active / paused / completed / cancelled`；一个会话的当前分支最多一组 active。
- `todos_json` 保存完整步骤数组，每步使用 `content / status / priority`；内容最多 150 字符，不允许重复或多条 in_progress。
- `last_run_id` 指向最近明确接管任务组的本会话 Run，用于执行关联和停止时定位；无关消息不改变它。
- `revision` 用于拒绝旧列表覆盖；`created_at` 保持初始创建时间，`updated_at` 用于排序及展示。

暂停不改变步骤的中断位置。全部步骤结束时，有完成项的组进入 completed，全取消的组进入 cancelled。明确取消整组可以保留已有步骤进度。已结束组不重新激活；新目标创建新组。

## 工具

`todowrite` 必须提交 `groupId`、`expectedRevision`、`title`、组 `status` 和完整 `todos`。新建时前两项均为 null 且 `title` 必填，后端生成业务标识；更新、暂停或恢复时两项均须提供，版本过期要求重新读取，`title` 传 null 沿用已有标题。

`todoread` 接受 `groupId`、`cursor`。两项为 null 时返回摘要第一页；指定 groupId 且 cursor 为 null 时返回完整组；列表续页传返回的 nextCursor。两个工具沿用“管理任务”能力配置。

每次模型请求从表中补充 active 组，或最近 paused 组的完整状态，清楚区分数据与指令。继续任务前读取最新版本；后续消息可能是讨论，不因任务未完成就自动继续。

## 提交与恢复

写执行器校验输入及版本并绑定当前工具调用。成功的原生结果追加时，`custom.task_group.state` 和结果在同一事务写入，表投影同步更新；失败不提交状态。直接调用与脚本子调用共用该边界，不从结果 details 补写。创建或激活另一组时，同事务暂停原 active 组。

停止、失败及重启恢复通过 Run 收尾边界保存暂停事实；按当前 Host 操作、工具身份、Run 状态及 revision 拒绝迟到更新。空闲停止不追溯修改其他任务。

分叉仅继承所选祖先链上的新版状态，沿用业务 groupId、重新分配内部自增 id，并暂停未完成组、清除源会话 Run 关联。替换最后消息时，在新输入接受事务中从保留的新状态恢复投影。旧格式工具列表不参与恢复。

## 查询与展示

- `GET /api/sessions/:sessionId/task-groups` 返回至多 20 个摘要及 nextCursor，不读取步骤正文。
- `GET /api/sessions/:sessionId/task-groups/:groupId` 返回完整组。
- 游标限定会话、分支及任务状态水位；变化后返回 `TASK_GROUP_CURSOR_INVALID`，重新读取第一页。
- 会话 snapshot/state 的 `currentTaskGroup` 优先返回 active，否则最近 paused，否则 null；历史组按需分页读取。

浮动徽标仅在当前真实 Run 已接管 active 组时显示。点击停止立即收起，等待输入或审批时停止转圈。顶部“任务”入口可查看各组和完整步骤；“继续此任务”仅填入明确目标的草稿，由用户发送后执行。

数据库升级只增加结构迁移，不读取或修改已有聊天内容，不回填历史任务。构建不会自动应用迁移；后端下次正常启动时沿用现有 Drizzle 迁移机制建表。

# 数据库 DDL 维护

本文记录当前 SQLite 表、字段、约束和索引。业务流程与应用层校验见 [Session Runtime Spec](architecture/session-runtime-storage-spec.md)。

## 维护规则

- 业务库定义以 `apps/backend/src/storage/schema.ts` 及其导出的 `video-canvas-schema.ts` 为准，v1 建库基线为 `apps/backend/drizzle/0000_initial.sql`，Drizzle 序号从 0 开始。SQL、`meta/0000_snapshot.json` 与 `meta/_journal.json` 配套维护；元数据中的 `version` 是 Drizzle 文件格式版本，不是应用版本或 DDL 序号。
- 修改业务结构后执行 `pnpm --filter @meerkat/backend db:generate --name <变更名>`，检查生成的 SQL、快照和 journal。后续 DDL 按序追加，仅维护结构变更。
- Drizzle Schema 不表达延迟外键；生成或重建 `run_event`、`tool_invocation` 时，需在 SQL 中保留下文标明的 `DEFERRABLE INITIALLY DEFERRED`，支持同事务删除正文与调用。
- 观测库 DDL 位于 `apps/backend/src/telemetry/storage-schema.ts`，独立格式版本从 1 开始，由 Worker 初始化并校验。
- 新数据目录从基线开始建库。已有同一基线的数据库在 Backend 启动时应用后续迁移。
- 表名与字段名使用单数 `snake_case`，索引使用 `<表名>_<用途>_idx`；Drizzle 定义使用单数 `camelCase` 加 `Table` 后缀。
- 除观测库注明的 `REAL` 时间外，时间列使用 Unix 毫秒 `INTEGER`；布尔值使用 `0/1`，JSON 使用 `TEXT`。业务库保留主键、外键、唯一约束和索引；任务组表另有状态、版本和非空 JSON 数组 CHECK，画布四表另有类型、状态、JSON 容量及时序 CHECK，完整内容、引用及归属仍由应用层校验。

## 业务库

位置：正式环境 `~/.meerkat/db/meerkat.sqlite3`，开发环境 `~/.meerkat-dev/db/meerkat.sqlite3`。启用外键、WAL、`synchronous=FULL` 和 `busy_timeout=5000`；`__drizzle_migrations` 由 Drizzle 管理。

### 表清单

| 表名                             | 字段数 |
| -------------------------------- | ------ |
| `project`                        | 9      |
| `video_project`                  | 3      |
| `workflow_video`                 | 7      |
| `workflow_video_node`            | 7      |
| `workflow_node_execution`        | 13     |
| `workflow_node_execution_result` | 6      |
| `session`                        | 15     |
| `attachment`                     | 7      |
| `run`                            | 8      |
| `session_task_group`             | 10     |
| `run_event`                      | 11     |
| `tool_invocation`                | 12     |
| `tool_approval`                  | 7      |

### `project`

| 字段                     | SQLite 类型 | 可空 | 默认值   |
| ------------------------ | ----------- | ---- | -------- |
| `id`                     | `TEXT`      | 否   | —        |
| `name`                   | `TEXT`      | 否   | —        |
| `type`                   | `TEXT`      | 否   | `'work'` |
| `directory`              | `TEXT`      | 否   | —        |
| `additional_directories` | `TEXT`      | 否   | `'[]'`   |
| `archived`               | `INTEGER`   | 否   | `0`      |
| `pinned`                 | `INTEGER`   | 否   | `0`      |
| `sort_order`             | `INTEGER`   | 否   | `0`      |
| `created_at`             | `INTEGER`   | 否   | —        |

| 约束 | 定义               |
| ---- | ------------------ |
| 主键 | `PRIMARY KEY (id)` |

| 索引                    | 唯一 | 列                       | WHERE |
| ----------------------- | ---- | ------------------------ | ----- |
| `project_directory_idx` | 是   | `directory`              | —     |
| `project_sort_idx`      | 否   | `sort_order, created_at` | —     |

### `video_project`

| 字段           | SQLite 类型 | 可空 | 默认值 |
| -------------- | ----------- | ---- | ------ |
| `project_id`   | `TEXT`      | 否   | —      |
| `aspect_ratio` | `TEXT`      | 否   | —      |
| `style_preset` | `TEXT`      | 否   | —      |

| 约束 | 定义                                                                                     |
| ---- | ---------------------------------------------------------------------------------------- |
| 主键 | `PRIMARY KEY (project_id)`                                                               |
| 外键 | `FOREIGN KEY (project_id) REFERENCES project (id) ON UPDATE NO ACTION ON DELETE CASCADE` |

### `session`

| 字段              | SQLite 类型 | 可空 | 默认值                               |
| ----------------- | ----------- | ---- | ------------------------------------ |
| `session_id`      | `TEXT`      | 否   | —                                    |
| `metadata`        | `TEXT`      | 否   | —                                    |
| `title`           | `TEXT`      | 是   | —                                    |
| `project_id`      | `TEXT`      | 是   | —                                    |
| `work_directory`  | `TEXT`      | 是   | —                                    |
| `agent_id`        | `TEXT`      | 否   | `'00000000000040008000000000000001'` |
| `permission_mode` | `TEXT`      | 否   | `'auto-approve'`                     |
| `sort_order`      | `INTEGER`   | 否   | `0`                                  |
| `pinned`          | `INTEGER`   | 否   | `0`                                  |
| `archived`        | `INTEGER`   | 否   | `0`                                  |
| `model`           | `TEXT`      | 是   | —                                    |
| `thinking_level`  | `TEXT`      | 否   | `'off'`                              |
| `mode`            | `TEXT`      | 否   | `'normal'`                           |
| `created_at`      | `INTEGER`   | 否   | —                                    |
| `updated_at`      | `INTEGER`   | 否   | —                                    |

| 约束 | 定义                                                                                      |
| ---- | ----------------------------------------------------------------------------------------- |
| 主键 | `PRIMARY KEY (session_id)`                                                                |
| 外键 | `FOREIGN KEY (project_id) REFERENCES project (id) ON UPDATE NO ACTION ON DELETE RESTRICT` |

| 索引                       | 唯一 | 列                       | WHERE |
| -------------------------- | ---- | ------------------------ | ----- |
| `session_project_sort_idx` | 否   | `project_id, sort_order` | —     |

`metadata` 保存完整 Pi SessionHeader JSON；`model`、`thinking_level` 为可重建的当前分支投影。

### `attachment`

| 字段           | SQLite 类型 | 可空 | 默认值 |
| -------------- | ----------- | ---- | ------ |
| `id`           | `TEXT`      | 否   | —      |
| `session_id`   | `TEXT`      | 是   | —      |
| `file_name`    | `TEXT`      | 否   | —      |
| `media_type`   | `TEXT`      | 否   | —      |
| `size`         | `INTEGER`   | 否   | —      |
| `storage_name` | `TEXT`      | 否   | —      |
| `created_at`   | `INTEGER`   | 否   | —      |

| 约束 | 定义                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------ |
| 主键 | `PRIMARY KEY (session_id, id)`                                                                   |
| 外键 | `FOREIGN KEY (session_id) REFERENCES session (session_id) ON UPDATE NO ACTION ON DELETE CASCADE` |

| 索引                     | 唯一 | 列                         | WHERE                |
| ------------------------ | ---- | -------------------------- | -------------------- |
| `attachment_pending_idx` | 是   | `id`                       | `session_id IS NULL` |
| `attachment_storage_idx` | 否   | `session_id, storage_name` | —                    |

`session_id IS NULL` 表示暂存上传。会话附件位于 `sessions/<sessionId>/attachments/<sha256>.blob`，暂存上传位于 `uploads/attachments/`。SQLite 普通复合主键允许 NULL，暂存 ID 由部分唯一索引约束。

### `run`

| 字段          | SQLite 类型 | 可空 | 默认值 |
| ------------- | ----------- | ---- | ------ |
| `id`          | `TEXT`      | 否   | —      |
| `session_id`  | `TEXT`      | 否   | —      |
| `status`      | `TEXT`      | 否   | —      |
| `created_at`  | `INTEGER`   | 否   | —      |
| `updated_at`  | `INTEGER`   | 否   | —      |
| `started_at`  | `INTEGER`   | 是   | —      |
| `finished_at` | `INTEGER`   | 是   | —      |
| `result_code` | `TEXT`      | 是   | —      |

| 约束 | 定义                                                                                               |
| ---- | -------------------------------------------------------------------------------------------------- |
| 主键 | `PRIMARY KEY (session_id, id)`                                                                     |
| 外键 | `FOREIGN KEY (session_id) REFERENCES session (session_id) ON UPDATE NO ACTION ON DELETE NO ACTION` |

| 索引                      | 唯一 | 列                           | WHERE |
| ------------------------- | ---- | ---------------------------- | ----- |
| `run_session_active_idx`  | 否   | `session_id`                 | —     |
| `run_session_created_idx` | 否   | `session_id, created_at, id` | —     |

`result_code` 为取消或终态的稳定业务结果码，正常运行及正常完成时为空。

### `session_task_group`

对应追加迁移为 [0003_session_task_group.sql](../apps/backend/drizzle/0003_session_task_group.sql)，配套维护快照与 journal；业务流程见[会话任务组](architecture/session-task-groups.md)。

| 字段          | SQLite 类型 | 可空 | 默认值 |
| ------------- | ----------- | ---- | ------ |
| `id`          | `INTEGER`   | 否   | —      |
| `group_id`    | `TEXT`      | 否   | —      |
| `session_id`  | `TEXT`      | 否   | —      |
| `title`       | `TEXT`      | 否   | —      |
| `status`      | `TEXT`      | 否   | —      |
| `todos_json`  | `TEXT`      | 否   | —      |
| `last_run_id` | `TEXT`      | 是   | —      |
| `revision`    | `INTEGER`   | 否   | —      |
| `created_at`  | `INTEGER`   | 否   | —      |
| `updated_at`  | `INTEGER`   | 否   | —      |

| 约束  | 定义                                                                                                                                   |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 主键  | `id INTEGER PRIMARY KEY AUTOINCREMENT`                                                                                                 |
| 外键  | `FOREIGN KEY (session_id) REFERENCES session (session_id) ON UPDATE NO ACTION ON DELETE CASCADE`                                       |
| 外键  | `FOREIGN KEY (session_id, last_run_id) REFERENCES run (session_id, id) ON UPDATE NO ACTION ON DELETE NO ACTION`                        |
| CHECK | `status IN ('active', 'paused', 'completed', 'cancelled')`（`session_task_group_status_check`）                                        |
| CHECK | `revision > 0`（`session_task_group_revision_check`）                                                                                  |
| CHECK | `json_valid(todos_json) AND json_type(todos_json) = 'array' AND json_array_length(todos_json) > 0`（`session_task_group_todos_check`） |

| 索引                              | 唯一 | 列                                 | WHERE               |
| --------------------------------- | ---- | ---------------------------------- | ------------------- |
| `session_task_group_identity_idx` | 是   | `session_id, group_id`             | —                   |
| `session_task_group_active_idx`   | 是   | `session_id`                       | `status = 'active'` |
| `session_task_group_recent_idx`   | 否   | `session_id, updated_at, group_id` | —                   |

`id` 仅为内部自增主键；业务身份使用 `(session_id, group_id)`，接口字段为 `groupId`。部分唯一索引保证每个会话最多一组 `active`。`last_run_id` 关联最近明确接管任务的本会话 Run，可为空；`revision` 是用于拒绝旧版本覆盖的正整数版本。

`todos_json` 保存完整步骤数组，步骤字段为 `content / status / priority`；步骤内容、状态、优先级、去重及最多一条 `in_progress` 等规则由应用层校验。`created_at` 保留初始创建时间，`updated_at` 用于最近任务排序。

本表保存当前分支的可重建投影：`custom.task_group.state` Pi Entry 与表状态同事务写入，分支恢复时从所选祖先链重建。会话加载、模型请求、`todoread` 与前端快照直接查表；没有记录即没有任务，不从旧工具结果 `details` 回填。

### `run_event`

| 字段                 | SQLite 类型 | 可空 | 默认值 |
| -------------------- | ----------- | ---- | ------ |
| `id`                 | `INTEGER`   | 否   | —      |
| `session_id`         | `TEXT`      | 否   | —      |
| `run_id`             | `TEXT`      | 是   | —      |
| `tool_invocation_id` | `TEXT`      | 是   | —      |
| `seq`                | `INTEGER`   | 是   | —      |
| `type`               | `TEXT`      | 否   | —      |
| `data_id`            | `TEXT`      | 是   | —      |
| `entry_id`           | `TEXT`      | 是   | —      |
| `parent_entry_id`    | `TEXT`      | 是   | —      |
| `created_at`         | `INTEGER`   | 否   | —      |
| `data_json`          | `TEXT`      | 否   | —      |

| 约束 | 定义                                                                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 主键 | `id INTEGER PRIMARY KEY AUTOINCREMENT`                                                                                                   |
| 外键 | `FOREIGN KEY (session_id) REFERENCES session (session_id) ON UPDATE NO ACTION ON DELETE NO ACTION`                                       |
| 外键 | `FOREIGN KEY (tool_invocation_id) REFERENCES tool_invocation (id) ON UPDATE NO ACTION ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED` |
| 外键 | `FOREIGN KEY (session_id, run_id) REFERENCES run (session_id, id) ON UPDATE NO ACTION ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED` |

| 索引                                | 唯一 | 列                                   | WHERE                            |
| ----------------------------------- | ---- | ------------------------------------ | -------------------------------- |
| `run_event_run_seq_idx`             | 是   | `session_id, run_id, seq`            | `seq IS NOT NULL`                |
| `run_event_session_record_idx`      | 否   | `session_id, id`                     | —                                |
| `run_event_run_type_record_idx`     | 否   | `session_id, run_id, type, id`       | —                                |
| `run_event_pi_entry_idx`            | 否   | `session_id, entry_id`               | —                                |
| `run_event_pi_parent_idx`           | 否   | `session_id, parent_entry_id, id`    | `entry_id IS NOT NULL`           |
| `run_event_session_type_record_idx` | 否   | `session_id, type, id`               | —                                |
| `run_event_data_record_idx`         | 否   | `session_id, type, data_id, id`      | —                                |
| `run_event_tool_record_idx`         | 否   | `tool_invocation_id, session_id, id` | `tool_invocation_id IS NOT NULL` |

`id` 表示物理追加顺序；`entry_id`、`parent_entry_id` 投影 Pi 身份与父关系；`data_id` 投影主要业务对象身份，均与完整 `data_json` 同事务写入。`data_id` 不唯一：计划记录使用计划 ID，图片请求记录使用请求 ID，无单一业务对象时为空。`seq` 为 Run 内公开事件序号，原生 Entry 为空。

### `tool_invocation`

| 字段                   | SQLite 类型 | 可空 | 默认值 |
| ---------------------- | ----------- | ---- | ------ |
| `id`                   | `TEXT`      | 否   | —      |
| `session_id`           | `TEXT`      | 否   | —      |
| `run_id`               | `TEXT`      | 是   | —      |
| `event_id`             | `INTEGER`   | 否   | —      |
| `tool_call_id`         | `TEXT`      | 否   | —      |
| `tool_name`            | `TEXT`      | 否   | —      |
| `parent_invocation_id` | `TEXT`      | 是   | —      |
| `status`               | `TEXT`      | 否   | —      |
| `created_at`           | `INTEGER`   | 否   | —      |
| `updated_at`           | `INTEGER`   | 否   | —      |
| `started_at`           | `INTEGER`   | 是   | —      |
| `finished_at`          | `INTEGER`   | 是   | —      |

| 约束 | 定义                                                                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 主键 | `PRIMARY KEY (id)`                                                                                                                       |
| 外键 | `FOREIGN KEY (session_id) REFERENCES session (session_id) ON UPDATE NO ACTION ON DELETE NO ACTION`                                       |
| 外键 | `FOREIGN KEY (event_id) REFERENCES run_event (id) ON UPDATE NO ACTION ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED`                 |
| 外键 | `FOREIGN KEY (parent_invocation_id) REFERENCES tool_invocation (id) ON UPDATE NO ACTION ON DELETE CASCADE`                               |
| 外键 | `FOREIGN KEY (session_id, run_id) REFERENCES run (session_id, id) ON UPDATE NO ACTION ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED` |

| 索引                              | 唯一 | 列                                                         | WHERE                 |
| --------------------------------- | ---- | ---------------------------------------------------------- | --------------------- |
| `tool_invocation_call_idx`        | 是   | `session_id, event_id, tool_call_id`                       | —                     |
| `tool_invocation_event_idx`       | 否   | `event_id`                                                 | —                     |
| `tool_invocation_parent_idx`      | 否   | `parent_invocation_id, session_id, run_id, created_at, id` | —                     |
| `tool_invocation_unfinished_idx`  | 否   | `session_id, id`                                           | `finished_at IS NULL` |
| `tool_invocation_run_created_idx` | 否   | `session_id, run_id, created_at, id`                       | —                     |

`event_id` 关联原始 Assistant 的 `pi.message` 记录，子调用继承该关联；协议 `messageId` 从关联记录的 `entry_id` 读取。

### `tool_approval`

| 字段                 | SQLite 类型 | 可空 | 默认值 |
| -------------------- | ----------- | ---- | ------ |
| `id`                 | `TEXT`      | 否   | —      |
| `tool_invocation_id` | `TEXT`      | 否   | —      |
| `status`             | `TEXT`      | 否   | —      |
| `requested_at`       | `INTEGER`   | 否   | —      |
| `expires_at`         | `INTEGER`   | 是   | —      |
| `resolved_at`        | `INTEGER`   | 是   | —      |
| `result_code`        | `TEXT`      | 是   | —      |

| 约束 | 定义                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------- |
| 主键 | `PRIMARY KEY (id)`                                                                                       |
| 外键 | `FOREIGN KEY (tool_invocation_id) REFERENCES tool_invocation (id) ON UPDATE NO ACTION ON DELETE CASCADE` |

| 索引                                 | 唯一 | 列                         | WHERE |
| ------------------------------------ | ---- | -------------------------- | ----- |
| `tool_approval_invocation_idx`       | 是   | `tool_invocation_id`       | —     |
| `tool_approval_status_requested_idx` | 否   | `status, requested_at, id` | —     |

`result_code` 表示审批结束的具体情形；等待中及正常人工批准、拒绝时为空。

### 图片画布四表

画布四表由 `0002_video_canvas` 创建。`0004_canvas_video_generation` 扩展执行表的 action 约束，支持 `generate-video`。迁移在启用外键的事务中复制和替换执行、结果与节点三张表，保留原有记录、当前选择、索引和外键。[Drizzle 表定义](../apps/backend/src/storage/video-canvas-schema.ts) · [画布建表 SQL](../apps/backend/drizzle/0002_video_canvas.sql) · [视频生成迁移](../apps/backend/drizzle/0004_canvas_video_generation.sql)

### `workflow_video`

| 字段                  | SQLite 类型 | 可空 | 默认值 |
| --------------------- | ----------- | ---- | ------ |
| `id`                  | `TEXT`      | 否   | —      |
| `project_id`          | `TEXT`      | 否   | —      |
| `orchestration_yaml`  | `TEXT`      | 否   | —      |
| `definition_revision` | `INTEGER`   | 否   | —      |
| `status`              | `TEXT`      | 否   | —      |
| `created_at`          | `INTEGER`   | 否   | —      |
| `updated_at`          | `INTEGER`   | 否   | —      |

主键 `id`；`project_id` 外键引用 `video_project.project_id`，删除 `RESTRICT`。CHECK 要求版本大于零、状态属于空闲或执行生命周期。

| 索引                         | 唯一 | 列           | WHERE |
| ---------------------------- | ---- | ------------ | ----- |
| `workflow_video_project_idx` | 是   | `project_id` | —     |

`status` 是执行记录的可重建摘要，与执行状态事务更新：优先活动执行，其次按 `created_at DESC, id DESC` 的最近执行。执行变化不递增创作定义版本。

### `workflow_video_node`

| 字段                 | SQLite 类型 | 可空 | 默认值 |
| -------------------- | ----------- | ---- | ------ |
| `workflow_id`        | `TEXT`      | 否   | —      |
| `node_id`            | `TEXT`      | 否   | —      |
| `node_type`          | `TEXT`      | 否   | —      |
| `config`             | `TEXT`      | 否   | —      |
| `selected_result_id` | `TEXT`      | 是   | —      |
| `created_at`         | `INTEGER`   | 否   | —      |
| `updated_at`         | `INTEGER`   | 否   | —      |

主键 `(workflow_id, node_id)`；`workflow_id` 引用 `workflow_video.id`，`selected_result_id` 引用 `workflow_node_execution_result.id`，均为删除 `RESTRICT`。节点删除不删除执行历史。CHECK 限定四种内容类型，`config` 为有效 JSON 且不超过 128 KiB；当前内容互斥、候选归属及业务锁在定义事务校验。

每轮图片或视频结果首次收口时，将 `created_at, id` 稳定排序中的首个可用结果写入 `selected_result_id`，清空 `config.content`，并在同一事务递增定义版本。没有可用结果时保留原内容。用户可手动切换候选，已结束观察的迟到结果归原历史。`imageGroups`、`videoGroups` 与 `currentImages`、`currentVideos` 由当前选择、执行结果和项目素材元数据重建。

### `workflow_node_execution`

| 字段          | SQLite 类型 | 可空 | 默认值 |
| ------------- | ----------- | ---- | ------ |
| `id`          | `TEXT`      | 否   | —      |
| `workflow_id` | `TEXT`      | 否   | —      |
| `node_id`     | `TEXT`      | 否   | —      |
| `node_type`   | `TEXT`      | 否   | —      |
| `action`      | `TEXT`      | 否   | —      |
| `status`      | `TEXT`      | 否   | —      |
| `result_code` | `TEXT`      | 是   | —      |
| `message`     | `TEXT`      | 是   | —      |
| `metadata`    | `TEXT`      | 否   | —      |
| `created_at`  | `INTEGER`   | 否   | —      |
| `updated_at`  | `INTEGER`   | 否   | —      |
| `finished_at` | `INTEGER`   | 是   | —      |
| `closed_at`   | `INTEGER`   | 是   | —      |

主键 `id`；`workflow_id` 外键引用 `workflow_video.id`，删除 `RESTRICT`；不对当前节点建外键，以保留删除节点后的历史。CHECK 限定节点类型、状态、消息最多 300 字符及有效 JSON（128 KiB）。`workflow_node_execution_action_check` 允许 `optimize-prompt`、`generate-image`、`generate-video`。明确终态须同时具有 `finished_at` 与 `closed_at`，其他状态的 `finished_at` 为空。

| 索引                                              | 唯一 | 列                                             | WHERE                 |
| ------------------------------------------------- | ---- | ---------------------------------------------- | --------------------- |
| `workflow_node_execution_workflow_active_idx`     | 是   | `workflow_id`                                  | `closed_at IS NULL`   |
| `workflow_node_execution_node_created_idx`        | 否   | `workflow_id, node_id, created_at, id`         | —                     |
| `workflow_node_execution_node_action_created_idx` | 否   | `workflow_id, node_id, action, created_at, id` | —                     |
| `workflow_node_execution_unfinished_idx`          | 否   | `status, updated_at, id`                       | `finished_at IS NULL` |

`metadata` 保存不可变模型身份、结果阶段和首次提交时间。视频执行可保存 `videoProgress` 及私有 `videoTask`。私有回执包含上游视频 ID、供应商额外任务 ID（如有）及连接指纹，供 Backend 比对原连接和任务。对外响应仅投影模型、时间、阶段及进度。执行槽以 `closed_at` 判断，结果未知可在结束观察后仍无 `finished_at`。

### `workflow_node_execution_result`

| 字段           | SQLite 类型 | 可空 | 默认值 |
| -------------- | ----------- | ---- | ------ |
| `id`           | `TEXT`      | 否   | —      |
| `execution_id` | `TEXT`      | 否   | —      |
| `content`      | `TEXT`      | 是   | —      |
| `status`       | `TEXT`      | 否   | —      |
| `created_at`   | `INTEGER`   | 否   | —      |
| `finished_at`  | `INTEGER`   | 是   | —      |

主键 `id`；`execution_id` 外键引用 `workflow_node_execution.id`，删除 `RESTRICT`。CHECK 限定 `pending / available / failed`；pending 完成时间为空，两个终态均有各自的完成时间；content 不超过 128 KiB，available 必须有正文。

| 索引                                                   | 唯一 | 列                             | WHERE |
| ------------------------------------------------------ | ---- | ------------------------------ | ----- |
| `workflow_node_execution_result_execution_created_idx` | 否   | `execution_id, created_at, id` | —     |

`content` 按原执行的 action 解释。提示词优化保存正文，图片和视频生成保存 `{ "assetId": "…" }` JSON 字符串。结果身份与候选批次先入库，文件原子发布到项目目录后终结结果。

## 观测库

位置：正式环境 `~/.meerkat/db/telemetry.sqlite3`，开发环境 `~/.meerkat-dev/db/telemetry.sqlite3`。格式版本为 1；`user_version` 与 `telemetry_metadata.format_version` 保持一致。启用外键、WAL 和 `synchronous=NORMAL`。

### 表清单

| 表名                    | 字段数 |
| ----------------------- | ------ |
| `telemetry_metadata`    | 3      |
| `telemetry_span`        | 10     |
| `telemetry_trace`       | 7      |
| `telemetry_span_entity` | 5      |

### `telemetry_metadata`

| 字段             | SQLite 类型 | 可空 | 默认值 |
| ---------------- | ----------- | ---- | ------ |
| `singleton`      | `INTEGER`   | 否   | —      |
| `format_version` | `INTEGER`   | 否   | —      |
| `created_at_ms`  | `INTEGER`   | 否   | —      |

| 约束 | 定义                      |
| ---- | ------------------------- |
| 主键 | `PRIMARY KEY (singleton)` |

### `telemetry_span`

| 字段             | SQLite 类型 | 可空 | 默认值 |
| ---------------- | ----------- | ---- | ------ |
| `trace_id`       | `TEXT`      | 否   | —      |
| `span_id`        | `TEXT`      | 否   | —      |
| `parent_span_id` | `TEXT`      | 是   | —      |
| `name`           | `TEXT`      | 否   | —      |
| `kind`           | `TEXT`      | 否   | —      |
| `status_code`    | `TEXT`      | 否   | —      |
| `start_time_ms`  | `REAL`      | 否   | —      |
| `end_time_ms`    | `REAL`      | 否   | —      |
| `received_at_ms` | `INTEGER`   | 否   | —      |
| `snapshot_json`  | `TEXT`      | 否   | —      |

| 约束 | 定义                              |
| ---- | --------------------------------- |
| 主键 | `PRIMARY KEY (trace_id, span_id)` |

| 索引                          | 唯一 | 列                                  | WHERE |
| ----------------------------- | ---- | ----------------------------------- | ----- |
| `telemetry_span_start_idx`    | 否   | `trace_id, start_time_ms, span_id`  | —     |
| `telemetry_span_received_idx` | 否   | `received_at_ms, trace_id, span_id` | —     |

### `telemetry_trace`

| 字段                  | SQLite 类型 | 可空 | 默认值 |
| --------------------- | ----------- | ---- | ------ |
| `trace_id`            | `TEXT`      | 否   | —      |
| `root_span_id`        | `TEXT`      | 是   | —      |
| `start_time_ms`       | `REAL`      | 否   | —      |
| `end_time_ms`         | `REAL`      | 否   | —      |
| `last_received_at_ms` | `INTEGER`   | 否   | —      |
| `span_count`          | `INTEGER`   | 否   | —      |
| `error_count`         | `INTEGER`   | 否   | —      |

| 约束 | 定义                     |
| ---- | ------------------------ |
| 主键 | `PRIMARY KEY (trace_id)` |

### `telemetry_span_entity`

| 字段           | SQLite 类型 | 可空 | 默认值 |
| -------------- | ----------- | ---- | ------ |
| `trace_id`     | `TEXT`      | 否   | —      |
| `span_id`      | `TEXT`      | 否   | —      |
| `entity_type`  | `TEXT`      | 否   | —      |
| `entity_scope` | `TEXT`      | 否   | —      |
| `entity_id`    | `TEXT`      | 否   | —      |

| 约束 | 定义                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------- |
| 主键 | `PRIMARY KEY (trace_id, span_id, entity_type, entity_scope, entity_id)`                           |
| 外键 | `FOREIGN KEY (trace_id, span_id) REFERENCES telemetry_span (trace_id, span_id) ON DELETE CASCADE` |

| 索引                               | 唯一 | 列                                                        | WHERE |
| ---------------------------------- | ---- | --------------------------------------------------------- | ----- |
| `telemetry_span_entity_lookup_idx` | 否   | `entity_type, entity_scope, entity_id, trace_id, span_id` | —     |

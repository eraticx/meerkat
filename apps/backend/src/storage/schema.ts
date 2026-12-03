import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

import { DEFAULT_AGENT_ID } from "./identifiers.js";

export { DEFAULT_AGENT_ID } from "./identifiers.js";
export {
  workflowVideoTable,
  workflowVideoNodeTable,
  workflowNodeExecutionTable,
  workflowNodeExecutionResultTable,
} from "./video-canvas-schema.js";

/** Registered project metadata; directory contents and creation assets remain on disk. */
export const projectTable = sqliteTable(
  "project",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    type: text("type", { enum: ["work", "video"] })
      .notNull()
      .default("work"),
    /** Canonical primary directory path, exposed as rootPath by the Project API. */
    directory: text("directory").notNull(),
    /** Additional directory paths, exposed as additionalRootPaths by the Project API. */
    additionalDirectories: text("additional_directories", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    /** 独立于手动排序保存，取消置顶时可恢复原位置。 */
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("project_directory_idx").on(table.directory),
    index("project_sort_idx").on(table.sortOrder, table.createdAt),
  ],
);

/** One-to-one video defaults; deleting the parent project removes only this metadata. */
export const videoProjectTable = sqliteTable("video_project", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projectTable.id, { onDelete: "cascade" }),
  aspectRatio: text("aspect_ratio", { enum: ["16:9", "9:16", "1:1"] }).notNull(),
  stylePreset: text("style_preset", { enum: ["cinematic"] }).notNull(),
});

/** 会话元数据及列表投影；当前位置由 run_event 最后一条 Pi Entry 推导。 */
export const sessionTable = sqliteTable(
  "session",
  {
    sessionId: text("session_id").primaryKey(),
    /** 会话原生元数据，保存完整 Pi SessionHeader JSON；创建后不变，不参与事件序列。 */
    metadata: text("metadata").notNull(),
    title: text("title"),
    projectId: text("project_id").references(() => projectTable.id, { onDelete: "restrict" }),
    /** Canonical work directory override; null resolves the project or isolated Session directory. */
    workDirectory: text("work_directory"),
    /** Current Agent association; user switches and deleted-Agent fallback may replace it. */
    agentId: text("agent_id").notNull().default(DEFAULT_AGENT_ID),
    permissionMode: text("permission_mode", {
      enum: ["auto-approve", "full-access"],
    })
      .notNull()
      .default("auto-approve"),
    sortOrder: integer("sort_order").notNull().default(0),
    /** 在所属项目或独立会话分组中优先展示，不改变 sort_order。 */
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    /** Active-branch model projection; Pi model-change Entries remain authoritative. */
    model: text("model", { mode: "json" }).$type<{
      provider: string;
      modelId: string;
    }>(),
    /** Active-branch thinking projection, rebuilt from Pi thinking-level Entries. */
    thinkingLevel: text("thinking_level").notNull().default("off"),
    /** 当前分支的工作模式投影；模式及实施 Entry 追加、分支切换和索引重建时同步。 */
    mode: text("mode", { enum: ["normal", "plan"] })
      .notNull()
      .default("normal"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("session_project_sort_idx").on(table.projectId, table.sortOrder)],
);

/** 会话私有附件；文件保留到会话删除，null 会话表示尚未归档的上传。 */
export const attachmentTable = sqliteTable(
  "attachment",
  {
    id: text("id").notNull(),
    /** fork 保留附件 ID，但复制文件与元数据；暂存上传通过部分唯一索引约束 ID。 */
    sessionId: text("session_id").references(() => sessionTable.sessionId, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    mediaType: text("media_type", {
      enum: ["image/png", "image/jpeg", "image/webp", "image/gif"],
    }).notNull(),
    size: integer("size").notNull(),
    storageName: text("storage_name").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    // SQLite 的普通复合主键允许 null；暂存区额外限制同 ID 只能有一条记录。
    primaryKey({ columns: [table.sessionId, table.id] }),
    uniqueIndex("attachment_pending_idx")
      .on(table.id)
      .where(sql`${table.sessionId} IS NULL`),
    index("attachment_storage_idx").on(table.sessionId, table.storageName),
  ],
);

/** One question, identified by its original Pi input Entry within a Session. */
export const runTable = sqliteTable(
  "run",
  {
    id: text("id").notNull(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessionTable.sessionId),
    status: text("status", {
      enum: [
        "pending",
        "running",
        "waiting_approval",
        "waiting_input",
        "cancelling",
        "completed",
        "failed",
        "cancelled",
        "interrupted",
      ],
    }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    /** 取消意图或终态的稳定业务结果码；正常运行及正常完成时为空。 */
    resultCode: text("result_code"),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.id] }),
    index("run_session_active_idx").on(table.sessionId),
    index("run_session_created_idx").on(table.sessionId, table.createdAt, table.id),
  ],
);

/** 当前分支任务组的可重建状态；新版状态 Entry 与本表在同一事务同步，业务关联使用 groupId。 */
export const sessionTaskGroupTable = sqliteTable(
  "session_task_group",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    groupId: text("group_id").notNull(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessionTable.sessionId, { onDelete: "cascade" }),
    title: text("title").notNull(),
    status: text("status", { enum: ["active", "paused", "completed", "cancelled"] }).notNull(),
    todosJson: text("todos_json").notNull(),
    /** 最近接管的 Run；分叉后的任务不继承源会话的执行关联。 */
    lastRunId: text("last_run_id"),
    revision: integer("revision").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("session_task_group_identity_idx").on(table.sessionId, table.groupId),
    uniqueIndex("session_task_group_active_idx")
      .on(table.sessionId)
      .where(sql`${table.status} = 'active'`),
    index("session_task_group_recent_idx").on(table.sessionId, table.updatedAt, table.groupId),
    foreignKey({
      columns: [table.sessionId, table.lastRunId],
      foreignColumns: [runTable.sessionId, runTable.id],
    }),
    check(
      "session_task_group_status_check",
      sql`${table.status} IN ('active', 'paused', 'completed', 'cancelled')`,
    ),
    check("session_task_group_revision_check", sql`${table.revision} > 0`),
    check(
      "session_task_group_todos_check",
      sql`json_valid(${table.todosJson}) AND json_type(${table.todosJson}) = 'array' AND json_array_length(${table.todosJson}) > 0`,
    ),
  ],
);

/** A real root or nested call; bodies are located through its committed events. */
export const toolInvocationTable = sqliteTable(
  "tool_invocation",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessionTable.sessionId),
    runId: text("run_id"),
    /** 原始 Assistant 的 pi.message 记录；DDL 保留延迟外键，允许同事务删除正文及调用。 */
    eventId: integer("event_id")
      .notNull()
      .references((): AnySQLiteColumn => runEventTable.id),
    toolCallId: text("tool_call_id").notNull(),
    toolName: text("tool_name").notNull(),
    parentInvocationId: text("parent_invocation_id").references(
      (): AnySQLiteColumn => toolInvocationTable.id,
      { onDelete: "cascade" },
    ),
    status: text("status", {
      enum: [
        "pending",
        "waiting_approval",
        "waiting_input",
        "running",
        "succeeded",
        "failed",
        "cancelled",
        "unknown",
      ],
    }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    foreignKey({
      columns: [table.sessionId, table.runId],
      foreignColumns: [runTable.sessionId, runTable.id],
    }),
    uniqueIndex("tool_invocation_call_idx").on(table.sessionId, table.eventId, table.toolCallId),
    index("tool_invocation_event_idx").on(table.eventId),
    index("tool_invocation_parent_idx").on(
      table.parentInvocationId,
      table.sessionId,
      table.runId,
      table.createdAt,
      table.id,
    ),
    index("tool_invocation_unfinished_idx")
      .on(table.sessionId, table.id)
      .where(sql`${table.finishedAt} IS NULL`),
    index("tool_invocation_run_created_idx").on(
      table.sessionId,
      table.runId,
      table.createdAt,
      table.id,
    ),
  ],
);

/** Human decisions survive restart; their in-memory execution permission does not. */
export const toolApprovalTable = sqliteTable(
  "tool_approval",
  {
    id: text("id").primaryKey(),
    toolInvocationId: text("tool_invocation_id")
      .notNull()
      .references(() => toolInvocationTable.id, { onDelete: "cascade" }),
    status: text("status", {
      enum: ["pending", "approved", "rejected", "cancelled", "expired"],
    }).notNull(),
    requestedAt: integer("requested_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
    /** 审批结果码；正常人工批准、拒绝时为空。 */
    resultCode: text("result_code"),
  },
  (table) => [
    uniqueIndex("tool_approval_invocation_idx").on(table.toolInvocationId),
    index("tool_approval_status_requested_idx").on(table.status, table.requestedAt, table.id),
  ],
);

/** Pi Entries and public events. Read INTEGER IDs through safe-integer statements. */
export const runEventTable = sqliteTable(
  "run_event",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessionTable.sessionId),
    runId: text("run_id"),
    toolInvocationId: text("tool_invocation_id").references(() => toolInvocationTable.id),
    seq: integer("seq"),
    /** 内置 Custom 使用登记的 custom.*；外部扩展保持固定 Pi 类别。 */
    type: text("type").notNull(),
    /** 主要业务对象的可重建投影，与正文同事务写入；无单一对象时为空。 */
    dataId: text("data_id"),
    /** Pi Entry 身份随原生正文同事务写入，应用事件保持为空。 */
    entryId: text("entry_id"),
    /** Pi parentId 的可重建投影，引用同会话 Entry；根节点及非 Entry 记录为空。 */
    parentEntryId: text("parent_entry_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    dataJson: text("data_json").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.sessionId, table.runId],
      foreignColumns: [runTable.sessionId, runTable.id],
    }),
    uniqueIndex("run_event_run_seq_idx")
      .on(table.sessionId, table.runId, table.seq)
      .where(sql`${table.seq} IS NOT NULL`),
    index("run_event_session_record_idx").on(table.sessionId, table.id),
    index("run_event_run_type_record_idx").on(table.sessionId, table.runId, table.type, table.id),
    index("run_event_pi_entry_idx").on(table.sessionId, table.entryId),
    index("run_event_pi_parent_idx")
      .on(table.sessionId, table.parentEntryId, table.id)
      .where(sql`${table.entryId} IS NOT NULL`),
    index("run_event_session_type_record_idx").on(table.sessionId, table.type, table.id),
    index("run_event_data_record_idx").on(table.sessionId, table.type, table.dataId, table.id),
    index("run_event_tool_record_idx")
      .on(table.toolInvocationId, table.sessionId, table.id)
      .where(sql`${table.toolInvocationId} IS NOT NULL`),
  ],
);

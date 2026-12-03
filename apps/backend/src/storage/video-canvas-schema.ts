import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { videoProjectTable } from "./schema.js";

/** 每视频项目唯一的创作定义；状态摘要与执行变化同事务更新，不代表整体运行。 */
export const workflowVideoTable = sqliteTable(
  "workflow_video",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => videoProjectTable.projectId, { onDelete: "restrict" }),
    orchestrationYaml: text("orchestration_yaml").notNull(),
    definitionRevision: integer("definition_revision").notNull(),
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("workflow_video_project_idx").on(table.projectId),
    check("workflow_video_revision_check", sql`${table.definitionRevision} > 0`),
    check(
      "workflow_video_status_check",
      sql`${table.status} IN ('idle','accepted','submitting','running','completed','failed','unknown','cancelled')`,
    ),
  ],
);

/** 节点删除不删除执行；当前本地内容与候选选择的归属、互斥在定义事务校验。 */
export const workflowVideoNodeTable = sqliteTable(
  "workflow_video_node",
  {
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflowVideoTable.id, { onDelete: "restrict" }),
    nodeId: text("node_id").notNull(),
    nodeType: text("node_type").notNull(),
    config: text("config").notNull(),
    selectedResultId: text("selected_result_id").references(
      (): AnySQLiteColumn => workflowNodeExecutionResultTable.id,
      { onDelete: "restrict" },
    ),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowId, table.nodeId] }),
    check(
      "workflow_video_node_type_check",
      sql`${table.nodeType} IN ('text','image','video','audio')`,
    ),
    check(
      "workflow_video_node_config_check",
      sql`json_valid(${table.config}) AND length(CAST(${table.config} AS BLOB)) <= 131072`,
    ),
  ],
);

/** 十三列独立操作历史；模型身份只存 metadata.model，输入、凭证及结果正文不入 metadata。 */
export const workflowNodeExecutionTable = sqliteTable(
  "workflow_node_execution",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflowVideoTable.id, { onDelete: "restrict" }),
    nodeId: text("node_id").notNull(),
    nodeType: text("node_type").notNull(),
    action: text("action").notNull(),
    status: text("status").notNull(),
    resultCode: text("result_code"),
    message: text("message"),
    metadata: text("metadata").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    finishedAt: integer("finished_at"),
    closedAt: integer("closed_at"),
  },
  (table) => [
    uniqueIndex("workflow_node_execution_workflow_active_idx")
      .on(table.workflowId)
      .where(sql`${table.closedAt} IS NULL`),
    index("workflow_node_execution_node_created_idx").on(
      table.workflowId,
      table.nodeId,
      table.createdAt,
      table.id,
    ),
    index("workflow_node_execution_node_action_created_idx").on(
      table.workflowId,
      table.nodeId,
      table.action,
      table.createdAt,
      table.id,
    ),
    index("workflow_node_execution_unfinished_idx")
      .on(table.status, table.updatedAt, table.id)
      .where(sql`${table.finishedAt} IS NULL`),
    check(
      "workflow_node_execution_type_check",
      sql`${table.nodeType} IN ('text','image','video','audio')`,
    ),
    check(
      "workflow_node_execution_action_check",
      sql`${table.action} IN ('optimize-prompt','generate-image','generate-video')`,
    ),
    check(
      "workflow_node_execution_status_check",
      sql`${table.status} IN ('accepted','submitting','running','completed','failed','unknown','cancelled')`,
    ),
    check(
      "workflow_node_execution_message_check",
      sql`${table.message} IS NULL OR length(${table.message}) <= 300`,
    ),
    check(
      "workflow_node_execution_metadata_check",
      sql`json_valid(${table.metadata}) AND length(CAST(${table.metadata} AS BLOB)) <= 131072`,
    ),
    check(
      "workflow_node_execution_finished_check",
      sql`(${table.status} IN ('completed','failed','cancelled') AND ${table.finishedAt} IS NOT NULL AND ${table.closedAt} IS NOT NULL) OR (${table.status} NOT IN ('completed','failed','cancelled') AND ${table.finishedAt} IS NULL)`,
    ),
  ],
);

/** 六列通用产物；文件引用按 action 编解码，两种处理终态都有自己的 finished_at。 */
export const workflowNodeExecutionResultTable = sqliteTable(
  "workflow_node_execution_result",
  {
    id: text("id").primaryKey(),
    executionId: text("execution_id")
      .notNull()
      .references(() => workflowNodeExecutionTable.id, { onDelete: "restrict" }),
    content: text("content"),
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
    finishedAt: integer("finished_at"),
  },
  (table) => [
    index("workflow_node_execution_result_execution_created_idx").on(
      table.executionId,
      table.createdAt,
      table.id,
    ),
    check(
      "workflow_node_execution_result_status_check",
      sql`${table.status} IN ('pending','available','failed')`,
    ),
    check(
      "workflow_node_execution_result_finished_check",
      sql`(${table.status} = 'pending' AND ${table.finishedAt} IS NULL) OR (${table.status} IN ('available','failed') AND ${table.finishedAt} IS NOT NULL)`,
    ),
    check(
      "workflow_node_execution_result_content_check",
      sql`${table.content} IS NULL OR length(CAST(${table.content} AS BLOB)) <= 131072`,
    ),
    check(
      "workflow_node_execution_result_available_check",
      sql`${table.status} != 'available' OR ${table.content} IS NOT NULL`,
    ),
  ],
);

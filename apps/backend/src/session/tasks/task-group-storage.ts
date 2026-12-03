import { z } from "zod";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  TASK_GROUP_STATE_ENTRY_TYPE,
  sessionTaskGroupSchema,
  sessionTaskGroupSummarySchema,
  taskGroupStateEntrySchema,
  type SessionTaskGroup,
  type SessionTaskGroupPage,
  type TaskGroupStateEntry,
} from "@meerkat/protocol";

import { ApiServiceError } from "../../server/errors.js";
import {
  inconsistent,
  rowInteger,
  rowNullableText,
  rowText,
  rowTime,
  type RuntimeRow,
  type RuntimeSql,
} from "../runtime/runtime-sql.js";

const cursorSchema = z
  .object({
    sessionId: z.string(),
    leafId: z.string().nullable(),
    watermark: z.string().nullable(),
    updatedAt: z.number().int().safe(),
    groupId: z.string(),
  })
  .strict();
const summaryColumns =
  "group_id, session_id, title, status, last_run_id, revision, created_at, updated_at";
const columns =
  "group_id, session_id, title, status, todos_json, last_run_id, revision, created_at, updated_at";

/** 当前任务状态只读新表；历史恢复只解析专用状态 Entry，不扫描工具 details。 */
export class SessionTaskGroups {
  public constructor(private readonly sql: RuntimeSql) {}

  /** 按会话和业务身份读取；不存在时返回 null，不回退到旧工具结果。 */
  public get(sessionId: string, groupId: string): SessionTaskGroup | null {
    const row = this.sql.get(
      `SELECT ${columns} FROM session_task_group WHERE session_id = ? AND group_id = ?`,
      sessionId,
      groupId,
    );
    return row ? fromRow(row) : null;
  }

  /** 当前组优先 active，否则返回最近 paused；终态组只通过列表查看。 */
  public current(sessionId: string): SessionTaskGroup | null {
    const active = this.sql.get(
      `SELECT ${columns} FROM session_task_group WHERE session_id = ? AND status = 'active'`,
      sessionId,
    );
    if (active) return fromRow(active);
    const paused = this.sql.get(
      `SELECT ${columns} FROM session_task_group WHERE session_id = ? AND status = 'paused' ORDER BY updated_at DESC, group_id DESC LIMIT 1`,
      sessionId,
    );
    return paused ? fromRow(paused) : null;
  }

  /** 有界分页；游标的会话、分支或任务水位变化时拒绝，调用方重新读取第一页。 */
  public page(sessionId: string, cursor?: string): SessionTaskGroupPage {
    const read = (): SessionTaskGroupPage => {
      const leaf = this.sql.get(
        "SELECT entry_id FROM run_event WHERE session_id = ? AND entry_id IS NOT NULL ORDER BY id DESC LIMIT 1",
        sessionId,
      );
      const leafId = leaf ? rowText(leaf, "entry_id") : null;
      const latest = this.sql.get(
        "SELECT id FROM run_event WHERE session_id = ? AND type = ? ORDER BY id DESC LIMIT 1",
        sessionId,
        TASK_GROUP_STATE_ENTRY_TYPE,
      );
      const watermark = latest ? rowInteger(latest, "id").toString() : null;
      let after: z.infer<typeof cursorSchema> | null = null;
      if (cursor !== undefined) {
        try {
          after = cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
        } catch {
          throw invalidCursor();
        }
        if (
          after.sessionId !== sessionId ||
          after.leafId !== leafId ||
          after.watermark !== watermark
        )
          throw invalidCursor();
      }
      const rows = this.sql
        .statement(
          `SELECT ${summaryColumns} FROM session_task_group WHERE session_id = ?${after ? " AND (updated_at, group_id) < (?, ?)" : ""} ORDER BY updated_at DESC, group_id DESC LIMIT 21`,
        )
        .all(sessionId, ...(after ? [after.updatedAt, after.groupId] : [])) as RuntimeRow[];
      const taskGroups = rows.slice(0, 20).map(summaryFromRow);
      const last = taskGroups.at(-1);
      return {
        sessionId,
        leafId,
        taskGroups,
        nextCursor:
          rows.length > 20 && last
            ? Buffer.from(
                JSON.stringify({
                  sessionId,
                  leafId,
                  watermark,
                  updatedAt: Date.parse(last.updatedAt),
                  groupId: last.groupId,
                }),
              ).toString("base64url")
            : null,
      };
    };
    return this.sql.database.client.inTransaction
      ? read()
      : this.sql.database.client.transaction(read).deferred();
  }

  /** 生成指定 Run 的暂停事实；空闲停止及其他 Run 不改变已有任务。 */
  public pauseState(
    sessionId: string,
    runId: string,
    reason: "stopped" | "failed" | "restarted",
  ): TaskGroupStateEntry | null {
    const group = this.current(sessionId);
    if (!group || group.status !== "active" || group.lastRunId !== runId) return null;
    const state = taskGroupStateEntrySchema.shape.group.strip().parse(group);
    return {
      version: 1,
      reason,
      group: {
        ...state,
        status: "paused",
        revision: state.revision + 1,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  /** 同事务应用专用事实；已提交旧版本重放不回退投影，同版本冲突或版本跳跃拒绝。 */
  public apply(sessionId: string, state: TaskGroupStateEntry): void {
    this.assertTransaction();
    const group = sessionTaskGroupSchema.parse({ ...state.group, sessionId });
    const existing = this.get(sessionId, group.groupId);
    // 原生 Entry 可幂等重交；较旧事实不应覆盖随后已提交的进度。
    if (existing && group.revision < existing.revision) return;
    if (existing && existing.revision === group.revision) {
      if (JSON.stringify(existing) !== JSON.stringify(group))
        throw inconsistent("同版本任务组状态冲突。");
      return;
    }
    if (existing && group.revision !== existing.revision + 1)
      throw inconsistent("任务组状态版本不连续。");
    this.sql.database.client
      .prepare(
        `INSERT INTO session_task_group (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, group_id) DO UPDATE SET title = excluded.title, status = excluded.status, todos_json = excluded.todos_json, last_run_id = excluded.last_run_id, revision = excluded.revision, updated_at = excluded.updated_at`,
      )
      .run(
        group.groupId,
        sessionId,
        group.title,
        group.status,
        JSON.stringify(group.todos),
        group.lastRunId,
        group.revision,
        Date.parse(group.createdAt),
        Date.parse(group.updatedAt),
      );
  }

  /** 删除当前投影，供会话删除或历史替换使用；不修改权威历史记录。 */
  public clear(sessionId: string): void {
    this.assertTransaction();
    this.sql.database.client
      .prepare("DELETE FROM session_task_group WHERE session_id = ?")
      .run(sessionId);
  }

  /** 从所选祖先链恢复新版状态；无新版记录即无任务，不导入旧 details。 */
  public rebuild(sessionId: string, leafId: string | null): void {
    this.assertTransaction();
    this.clear(sessionId);
    if (leafId === null) return;
    const rows = this.sql
      .statement(
        `WITH RECURSIVE path(id, entry_id, parent_id) AS (
      SELECT id, entry_id, parent_entry_id FROM run_event WHERE session_id = ? AND entry_id = ?
      UNION ALL SELECT body.id, body.entry_id, body.parent_entry_id FROM path JOIN run_event body ON body.session_id = ? AND body.entry_id = path.parent_id AND body.id < path.id
    ) SELECT body.data_json FROM path JOIN run_event body ON body.id = path.id WHERE body.type = ? ORDER BY body.id`,
      )
      .iterate(sessionId, leafId, sessionId, TASK_GROUP_STATE_ENTRY_TYPE);
    const latest = new Map<string, TaskGroupStateEntry>();
    for (const value of rows) {
      const entry = JSON.parse(rowText(value as RuntimeRow, "data_json")) as { data?: unknown };
      const state = taskGroupStateEntrySchema.parse(entry.data);
      latest.set(state.group.groupId, state);
    }
    // 暂停事实必须先于激活事实写入，满足单 active 的数据库约束。
    for (const state of [...latest.values()].sort(
      (a, b) => Number(a.group.status === "active") - Number(b.group.status === "active"),
    ))
      this.apply(sessionId, state);
  }

  /** 新增记录与投影同事务同步；调用方已经持久化全部 Entry 和 Run 归属。 */
  public capture(sessionId: string, entries: readonly SessionEntry[]): void {
    for (const entry of entries)
      if (entry.type === "custom" && entry.customType === TASK_GROUP_STATE_ENTRY_TYPE)
        this.apply(sessionId, taskGroupStateEntrySchema.parse(entry.data));
  }

  private assertTransaction(): void {
    if (!this.sql.database.client.inTransaction)
      throw inconsistent("任务组必须在统一会话事务中修改。");
  }
}

function fromRow(row: RuntimeRow): SessionTaskGroup {
  return sessionTaskGroupSchema.parse({
    ...summaryFromRow(row),
    todos: JSON.parse(rowText(row, "todos_json")) as unknown,
  });
}

function summaryFromRow(row: RuntimeRow) {
  return sessionTaskGroupSummarySchema.parse({
    groupId: rowText(row, "group_id"),
    sessionId: rowText(row, "session_id"),
    title: rowText(row, "title"),
    status: rowText(row, "status"),
    lastRunId: rowNullableText(row, "last_run_id"),
    revision: Number(rowInteger(row, "revision")),
    createdAt: rowTime(row, "created_at"),
    updatedAt: rowTime(row, "updated_at"),
  });
}

function invalidCursor(): ApiServiceError {
  return new ApiServiceError("TASK_GROUP_CURSOR_INVALID", "任务列表已变化，请重新读取第一页。");
}

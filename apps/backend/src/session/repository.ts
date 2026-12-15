import type { SessionManager } from "@earendil-works/pi-coding-agent";

import { asc, desc, eq, isNull, min } from "drizzle-orm";

import {
  piThinkingLevelSchema,
  sessionModeSchema,
  type SessionModel,
  type SessionMode,
  type PiThinkingLevel,
  type PermissionMode,
} from "@meerkat/protocol";

import { SessionContentRepository } from "./runtime/content-repository.js";
import { SessionRuntimeStorage } from "./runtime/runtime-storage.js";
import { SessionOrderConflictError } from "./errors.js";
import type { MeerkatDatabase } from "../storage/database.js";
import { sessionTable } from "../storage/schema.js";

/** 产品归属及可重建的 Pi 列表投影；不保存独立导航位置。 */
export interface SessionRecord {
  sessionId: string;
  title: string | null;
  projectId: string | null;
  /** Canonical work directory override; null uses the project or isolated Session directory. */
  workDirectory: string | null;
  agentId: string;
  permissionMode: PermissionMode;
  sortOrder: number;
  /** 导航置顶状态，不由 Pi 投影重建。 */
  pinned: boolean;
  archived: boolean;
  model: SessionModel | null;
  thinkingLevel: PiThinkingLevel;
  /** 从当前 Pi 分支重建的工作模式，供元数据查询直接读取。 */
  mode: SessionMode;
  createdAt: Date;
  updatedAt: Date;
}

/** SQLite repository for Session metadata, native content and runtime control facts. */
export class SessionRepository {
  public readonly runtime: SessionRuntimeStorage;
  public readonly content: SessionContentRepository;

  public constructor(private readonly database: MeerkatDatabase) {
    this.runtime = new SessionRuntimeStorage(database);
    this.content = new SessionContentRepository(this.runtime);
  }

  public listSessions(): SessionRecord[] {
    return this.database.orm
      .select()
      .from(sessionTable)
      .orderBy(asc(sessionTable.sortOrder), desc(sessionTable.updatedAt))
      .all()
      .map(toSessionRecord);
  }

  /**
   * 返回目标分组顶部之前的排序值，供新建、分叉及项目归属变更使用。
   * @param projectId - 目标项目；null 表示独立会话。
   * @returns 小于分组现有最小值的整数，空分组返回 -1。
   */
  public nextSortOrder(projectId: string | null): number {
    const row = this.database.orm
      .select({ sortOrder: min(sessionTable.sortOrder) })
      .from(sessionTable)
      .where(
        projectId === null ? isNull(sessionTable.projectId) : eq(sessionTable.projectId, projectId),
      )
      .get();
    return Math.min(0, row?.sortOrder ?? 0) - 1;
  }

  /**
   * 在事务中替换分组完整顺序，仅修改排序字段，保留更新时间。
   * @param projectId - 目标项目；null 表示独立会话。
   * @param sessionIds - 包含归档项的完整有序 ID 列表。
   * @returns 提交后的分组会话元数据。
   * @throws {SessionOrderConflictError} ID 缺失、重复或分组已变化。
   */
  public reorderSessions(projectId: string | null, sessionIds: readonly string[]): SessionRecord[] {
    return this.database.orm.transaction((transaction) => {
      const records = transaction
        .select()
        .from(sessionTable)
        .where(
          projectId === null
            ? isNull(sessionTable.projectId)
            : eq(sessionTable.projectId, projectId),
        )
        .all()
        .map(toSessionRecord);
      const byId = new Map(records.map((record) => [record.sessionId, record]));
      if (
        sessionIds.length !== records.length ||
        new Set(sessionIds).size !== sessionIds.length ||
        sessionIds.some((id) => !byId.has(id))
      )
        throw new SessionOrderConflictError();
      return sessionIds.map((sessionId, sortOrder) => {
        const record = byId.get(sessionId);
        if (!record) throw new SessionOrderConflictError();
        transaction
          .update(sessionTable)
          .set({ sortOrder })
          .where(eq(sessionTable.sessionId, sessionId))
          .run();
        return { ...record, sortOrder };
      });
    });
  }

  public getSession(sessionId: string): SessionRecord | null {
    const row = this.database.orm
      .select()
      .from(sessionTable)
      .where(eq(sessionTable.sessionId, sessionId))
      .get();
    return row ? toSessionRecord(row) : null;
  }

  /**
   * 同事务创建含不可变 Pi Header 的会话元数据及原生正文，不读取或写入 Pi 文件。
   * @param input - 已分配的内存 Pi 会话及产品元数据。
   * @returns 新建的持久化会话记录。
   * @throws 会话标识重复或数据库约束不满足时抛出存储错误。
   */
  public createSession(input: {
    sessionId: string;
    manager: SessionManager;
    title: string | null;
    projectId: string | null;
    /** 省略时沿用会话恢复的默认值；产品新建会话显式分配顶部位置。 */
    sortOrder?: number;
    workDirectory?: string | null;
    agentId: string;
    permissionMode: PermissionMode;
    model?: SessionModel | null;
    thinkingLevel?: PiThinkingLevel;
    /** 未提供投影时默认普通模式，后续由 Pi 索引刷新校正。 */
    mode?: SessionMode;
    createdAt?: Date;
    updatedAt?: Date;
    forkSource?: { sessionId: string; entryId: string };
  }): SessionRecord {
    if (input.manager.getSessionId() !== input.sessionId)
      throw new Error("Session metadata and native identity must match.");
    const now = new Date();
    this.content.create(
      input.manager,
      (metadata) =>
        this.database.orm
          .insert(sessionTable)
          .values({
            sessionId: input.sessionId,
            metadata,
            title: input.title,
            projectId: input.projectId,
            sortOrder: input.sortOrder ?? 0,
            workDirectory: input.workDirectory ?? null,
            agentId: input.agentId,
            permissionMode: input.permissionMode,
            model: input.model ?? null,
            thinkingLevel: input.thinkingLevel ?? "off",
            mode: input.mode ?? "normal",
            createdAt: input.createdAt ?? now,
            updatedAt: input.updatedAt ?? now,
          })
          .run(),
      input.forkSource,
    );
    this.runtime.changes.overviewChanged(input.sessionId);
    return this.requireSession(input.sessionId);
  }

  /** 更新指定产品元数据并返回完整记录；纯置顶变更保留更新时间，记录缺失时抛错。 */
  public updateSession(
    sessionId: string,
    values: Partial<{
      title: string | null;
      projectId: string | null;
      workDirectory: string | null;
      agentId: string;
      permissionMode: PermissionMode;
      sortOrder: number;
      pinned: boolean;
      archived: boolean;
    }>,
  ): SessionRecord {
    const previous = this.requireSession(sessionId);
    this.database.orm
      .update(sessionTable)
      .set({
        ...(values.title !== undefined ? { title: values.title } : {}),
        ...(values.projectId !== undefined ? { projectId: values.projectId } : {}),
        ...(values.workDirectory !== undefined ? { workDirectory: values.workDirectory } : {}),
        ...(values.agentId !== undefined ? { agentId: values.agentId } : {}),
        ...(values.permissionMode !== undefined ? { permissionMode: values.permissionMode } : {}),
        ...(values.sortOrder !== undefined ? { sortOrder: values.sortOrder } : {}),
        ...(values.pinned !== undefined ? { pinned: values.pinned } : {}),
        ...(values.archived !== undefined ? { archived: values.archived } : {}),
        updatedAt: Object.keys(values).some((key) => key !== "pinned") ? new Date() : undefined,
      })
      .where(eq(sessionTable.sessionId, sessionId))
      .run();
    const updated = this.requireSession(sessionId);
    if (
      previous.title !== updated.title ||
      previous.archived !== updated.archived ||
      previous.projectId !== updated.projectId
    )
      this.runtime.changes.overviewChanged(sessionId);
    return updated;
  }

  /** 项目归档状态提交后，仅通知其所属会话重新判断可见性。 */
  public projectVisibilityChanged(projectId: string): void {
    const rows = this.database.orm
      .select({ id: sessionTable.sessionId })
      .from(sessionTable)
      .where(eq(sessionTable.projectId, projectId))
      .all();
    for (const { id } of rows) this.runtime.changes.overviewChanged(id);
  }

  /** 刷新含当前分支工作模式的可重建 Pi 元数据，保留产品归属；记录缺失时抛错。 */
  public refreshPiCache(
    sessionId: string,
    values: {
      title: string | null;
      model: SessionModel | null;
      thinkingLevel: PiThinkingLevel;
      mode: SessionMode;
      createdAt: Date;
      updatedAt: Date;
    },
  ): SessionRecord {
    const current = this.requireSession(sessionId);
    if (
      current.title === values.title &&
      current.model?.provider === values.model?.provider &&
      current.model?.modelId === values.model?.modelId &&
      current.thinkingLevel === values.thinkingLevel &&
      current.mode === values.mode &&
      current.createdAt.getTime() === values.createdAt.getTime() &&
      current.updatedAt.getTime() === values.updatedAt.getTime()
    )
      return current;
    this.database.orm
      .update(sessionTable)
      .set({
        title: values.title,
        model: values.model,
        thinkingLevel: values.thinkingLevel,
        mode: values.mode,
        createdAt: values.createdAt,
        updatedAt: values.updatedAt,
      })
      .where(eq(sessionTable.sessionId, sessionId))
      .run();
    if (current.title !== values.title) this.runtime.changes.overviewChanged(sessionId);
    return this.requireSession(sessionId);
  }

  public deleteSession(sessionId: string): void {
    this.runtime.write(() => {
      this.runtime.taskGroups.clear(sessionId);
      this.runtime.sql.records.deleteSession(sessionId);
      this.database.orm.delete(sessionTable).where(eq(sessionTable.sessionId, sessionId)).run();
    });
    this.runtime.changes.sessionDeleted(sessionId);
  }

  private requireSession(sessionId: string): SessionRecord {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    return session;
  }
}

function toSessionRecord(row: typeof sessionTable.$inferSelect): SessionRecord {
  return {
    sessionId: row.sessionId,
    title: row.title,
    projectId: row.projectId,
    workDirectory: row.workDirectory,
    agentId: row.agentId,
    permissionMode: row.permissionMode,
    sortOrder: row.sortOrder,
    pinned: row.pinned,
    archived: row.archived,
    model: row.model,
    thinkingLevel: piThinkingLevelSchema.parse(row.thinkingLevel),
    mode: sessionModeSchema.parse(row.mode),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

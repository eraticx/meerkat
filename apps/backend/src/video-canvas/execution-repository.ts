import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  canvasExecutionSchema,
  canvasExecutionSummarySchema,
  type CanvasExecution,
  type CanvasModelSnapshot,
  type CanvasVideoProgress,
  type SubmitCanvasExecutionRequest,
  type CanvasExecutionResultCode,
  type CanvasExecutionQuery,
} from "@meerkat/protocol";
import type { MeerkatDatabase } from "../storage/database.js";
import {
  workflowNodeExecutionTable as executionTable,
  workflowNodeExecutionResultTable as resultTable,
  workflowVideoTable,
} from "../storage/schema.js";
import { ApiServiceError } from "../server/errors.js";
import {
  canvasStoredVideoTaskSchema,
  parseCanvasStoredMetadata,
  publicCanvasExecutionMetadata,
  type CanvasStoredExecutionMetadata,
  type CanvasStoredVideoTask,
} from "./execution-metadata.js";

export type CanvasStoredResult = Pick<
  CanvasExecution["results"][number],
  "id" | "executionId" | "content" | "status" | "createdAt" | "finishedAt"
>;

type ExecutionPatch = Partial<
  Pick<
    typeof executionTable.$inferInsert,
    "status" | "resultCode" | "message" | "finishedAt" | "closedAt"
  >
>;

/** 操作与通用产物仓储；所有状态转换均使用短事务，模型信息创建后不改写。 */
export class CanvasExecutionRepository {
  public constructor(
    private readonly database: MeerkatDatabase,
    /** 与首次收口处于同一事务，保存自动选中的当前媒体。 */
    private readonly onResultsSettled: (execution: CanvasExecution) => void,
  ) {}

  /** 读取一条原执行及按 created_at,id 排序的全部结果；未知身份返回 null。 */
  public get(id: string): CanvasExecution | null {
    const row = this.database.orm
      .select()
      .from(executionTable)
      .where(eq(executionTable.id, id))
      .get();
    if (!row) return null;
    try {
      const results = this.database.orm
        .select()
        .from(resultTable)
        .where(eq(resultTable.executionId, id))
        .orderBy(resultTable.createdAt, resultTable.id)
        .all()
        .map((result) => ({
          ...result,
          asset: null,
          available: row.action === "optimize-prompt" && result.status === "available",
        }));
      const { id: executionId, metadata, ...fields } = row;
      return canvasExecutionSchema.parse({
        ...fields,
        executionId,
        metadata: publicCanvasExecutionMetadata(metadata),
        results,
      });
    } catch {
      throw new ApiServiceError(
        "STORAGE_CONSISTENCY_ERROR",
        "画布执行或候选记录已损坏，未重新发送请求。",
      );
    }
  }

  /** 返回原执行，归属冲突独立报告，绝不通过同名节点或模型重新绑定。 */
  public require(workflowId: string, id: string): CanvasExecution {
    const execution = this.get(id);
    if (!execution)
      throw new ApiServiceError("CANVAS_EXECUTION_NOT_FOUND", "原执行尚未被接收或不存在。");
    if (execution.workflowId !== workflowId)
      throw new ApiServiceError("CANVAS_EXECUTION_CONFLICT", "执行身份不属于此画布。");
    return execution;
  }

  /** 每工作流最多一个未关闭执行；槽归属以 closed_at 为准，不以展示状态推测。 */
  public active(workflowId: string): CanvasExecution | null {
    const row = this.database.orm
      .select({ id: executionTable.id })
      .from(executionTable)
      .where(and(eq(executionTable.workflowId, workflowId), isNull(executionTable.closedAt)))
      .get();
    return row ? this.get(row.id) : null;
  }

  /** 按稳定复合游标分页；节点及 action 过滤不会改变旧记录归属。 */
  public list(
    workflowId: string,
    query: CanvasExecutionQuery,
  ): { executions: CanvasExecution[]; nextCursor: string | null } {
    const cursor = query.cursor ? this.require(workflowId, query.cursor) : null;
    const rows = this.database.orm
      .select({ id: executionTable.id })
      .from(executionTable)
      .where(
        and(
          eq(executionTable.workflowId, workflowId),
          query.nodeId ? eq(executionTable.nodeId, query.nodeId) : undefined,
          query.action ? eq(executionTable.action, query.action) : undefined,
          cursor
            ? or(
                lt(executionTable.createdAt, cursor.createdAt),
                and(
                  eq(executionTable.createdAt, cursor.createdAt),
                  lt(executionTable.id, cursor.executionId),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(desc(executionTable.createdAt), desc(executionTable.id))
      .limit(query.limit + 1)
      .all();
    return {
      executions: rows.slice(0, query.limit).map(({ id }) => this.require(workflowId, id)),
      nextCursor: rows.length > query.limit ? (rows[query.limit - 1]?.id ?? null) : null,
    };
  }

  /** 汇总每节点每操作的最近执行；活动执行另行优先，不按迟到回执覆盖摘要。 */
  public summaries(workflowId: string) {
    const rows = this.database.orm
      .select()
      .from(executionTable)
      .where(eq(executionTable.workflowId, workflowId))
      .orderBy(
        sql`${executionTable.closedAt} is null desc`,
        desc(executionTable.createdAt),
        desc(executionTable.id),
      )
      .all();
    const seen = new Set<string>();
    return rows
      .filter((row) => {
        const key = `${row.nodeId}:${row.action}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((row) => {
        const { id: executionId, metadata, ...fields } = row;
        return canvasExecutionSummarySchema.parse({
          ...fields,
          executionId,
          metadata: publicCanvasExecutionMetadata(metadata),
        });
      });
  }

  /** 在接收事务内执行最后一次定义检查并插入；唯一活动索引提供数据库级兜底。 */
  public accept(
    input: SubmitCanvasExecutionRequest,
    model: CanvasModelSnapshot,
    validate: () => void,
  ): CanvasExecution {
    return this.database.client.transaction(() => {
      const original = this.get(input.executionId);
      if (original) {
        if (
          original.workflowId !== input.workflowId ||
          original.nodeId !== input.nodeId ||
          original.action !== input.action
        )
          throw new ApiServiceError(
            "CANVAS_EXECUTION_CONFLICT",
            "相同执行 ID 不能提交到其他节点或操作。",
          );
        return original;
      }
      validate();
      if (this.active(input.workflowId))
        throw new ApiServiceError(
          "CANVAS_BUSY",
          "项目已有活动执行；结果未知时请先查询或明确结束观察。",
        );
      const now = Date.now();
      this.database.orm
        .insert(executionTable)
        .values({
          id: input.executionId,
          workflowId: input.workflowId,
          nodeId: input.nodeId,
          nodeType: input.action === "generate-video" ? "video" : "image",
          action: input.action,
          status: "accepted",
          metadata: JSON.stringify({ model }),
          createdAt: now,
          updatedAt: now,
        })
        .run();
      this.refreshSummary(input.workflowId);
      return this.require(input.workflowId, input.executionId);
    })();
  }

  /** 接收后、真实调用前记录提交开始；已取消或关闭的执行永远不会重新启动。 */
  public begin(id: string): boolean {
    return this.database.client.transaction(() => {
      const current = this.get(id);
      if (!current || current.status !== "accepted" || current.closedAt !== null) return false;
      this.patch(current, { status: "submitting" }, { startedAt: Date.now() });
      return true;
    })();
  }

  /** 已准备调用开始运行，不更改首次提交时间，也不重启已关闭的原执行。 */
  public running(id: string): void {
    this.database.client.transaction(() => {
      const current = this.get(id);
      if (current?.status === "submitting" && current.closedAt === null)
        this.patch(current, { status: "running" });
    })();
  }

  /** 录入首次创建回执，与排队状态同一事务，成功后才开始查询。 */
  public recordVideoTask(id: string, task: CanvasStoredVideoTask): void {
    this.database.client.transaction(() => {
      const current = this.get(id);
      if (
        current?.action !== "generate-video" ||
        current.status !== "submitting" ||
        current.closedAt !== null
      )
        throw new ApiServiceError(
          "CANVAS_EXECUTION_CONFLICT",
          "视频执行状态已变化，无法绑定任务回执。",
        );
      this.patch(
        current,
        { status: "running" },
        {
          videoTask: canvasStoredVideoTaskSchema.parse(task),
          videoProgress: { status: "queued", percent: null },
        },
      );
    })();
  }

  /** 返回原执行的私有视频回执。公开的工作流和历史响应只使用 get/summaries。 */
  public videoTask(id: string): CanvasStoredVideoTask | undefined {
    return this.storedMetadata(id)?.videoTask;
  }

  /** 重启后继续观察刚验证连接的原任务，清除此前的本地未知结论。 */
  public resumeVideoTask(id: string): void {
    this.database.client.transaction(() => {
      const current = this.get(id);
      if (
        current?.action === "generate-video" &&
        current.status === "unknown" &&
        current.closedAt === null &&
        !current.metadata.phase
      )
        this.patch(current, { status: "running", resultCode: null, message: null });
    })();
  }

  /** 仅活动视频任务记录有变化的公开进度，不更新已经收口的历史。 */
  public updateVideoProgress(id: string, progress: CanvasVideoProgress): void {
    this.database.client.transaction(() => {
      const current = this.get(id);
      if (
        current?.action !== "generate-video" ||
        current.status !== "running" ||
        current.closedAt !== null ||
        current.metadata.phase
      )
        return;
      const previous = current.metadata.videoProgress;
      if (progress.status !== previous?.status || progress.percent !== previous?.percent)
        this.patch(current, {}, { videoProgress: progress });
    })();
  }

  /** 本次调用返回后先原子保存完整候选批次和调用结论，再允许任何文件写入。 */
  public saveBatch(
    id: string,
    results: readonly CanvasStoredResult[],
    resultCode: CanvasExecutionResultCode | null,
    message: string | null,
  ): void {
    this.database.client.transaction(() => {
      const current = this.get(id);
      if (!current) throw new ApiServiceError("CANVAS_EXECUTION_NOT_FOUND", "原执行不存在。");
      if (current.metadata.phase) {
        if (
          results.length !== current.results.length ||
          results.some(
            (result) =>
              !current.results.some(
                (old) => old.id === result.id && old.content === result.content,
              ),
          )
        )
          throw new ApiServiceError(
            "CANVAS_EXECUTION_CONFLICT",
            "结果批次身份冲突，未重新分配候选。",
          );
        return;
      }
      for (const result of results) this.database.orm.insert(resultTable).values(result).run();
      this.patch(
        current,
        { status: current.closedAt === null ? "running" : current.status, resultCode, message },
        { phase: "persisting-results" },
      );
    })();
  }

  /** 候选与失败摘要同事务终结，最后一份同时收口执行；正文和原归属不改写。 */
  public settleResult(
    id: string,
    status: "available" | "failed",
    failure?: { code: CanvasExecutionResultCode; message: string },
  ): void {
    this.database.client.transaction(() => {
      const stored = this.database.orm
        .select()
        .from(resultTable)
        .where(eq(resultTable.id, id))
        .get();
      if (!stored || stored.status !== "pending") return;
      this.database.orm
        .update(resultTable)
        .set({ status, finishedAt: Date.now() })
        .where(and(eq(resultTable.id, id), eq(resultTable.status, "pending")))
        .run();
      const execution = this.get(stored.executionId);
      if (execution && status === "failed" && execution.resultCode === null)
        this.patch(execution, {
          resultCode: failure?.code ?? "RESULT_SAVE_FAILED",
          message:
            failure?.message ??
            (execution.action === "generate-video"
              ? "视频文件保存失败。"
              : "部分候选保存失败，已保存的可用候选予以保留。"),
        });
      // BetterSqlite3 的嵌套事务使用 savepoint，候选终态和最终摘要不会出现崩溃窗口。
      this.finish(stored.executionId);
    })();
  }

  /** 首次收口同时保存当前媒体。重复调用保留之后的手动选择。 */
  public finish(id: string): void {
    this.database.client.transaction(() => {
      const current = this.get(id);
      if (
        !current ||
        current.metadata.phase === "results-settled" ||
        current.results.some((result) => result.status === "pending")
      )
        return;
      this.onResultsSettled(current);
      let code = current.resultCode;
      let status: CanvasExecution["status"];
      if (code === "OUTCOME_UNKNOWN") status = "unknown";
      else if (current.closedAt !== null && ["failed", "cancelled"].includes(current.status))
        status = current.status;
      else if (code === "CANCELLED" || code === "NOT_SUBMITTED") status = "cancelled";
      else {
        if (!code && current.results.some((result) => result.status === "failed"))
          code = "RESULT_SAVE_FAILED";
        if (!code && !current.results.length) code = "NO_RESULT";
        status = code ? "failed" : "completed";
      }
      const now = Date.now();
      this.patch(
        current,
        {
          status,
          resultCode: code,
          message:
            code === "RESULT_SAVE_FAILED" && current.action === "generate-image"
              ? "部分候选保存失败，已保存的可用候选予以保留。"
              : current.message,
          finishedAt: status === "unknown" ? null : (current.finishedAt ?? now),
          closedAt: status === "unknown" ? current.closedAt : (current.closedAt ?? now),
        },
        { phase: "results-settled" },
      );
    })();
  }

  /** 本地未提交失败、重启恢复或显式关闭观察；不能重启任何旧执行。 */
  public terminate(
    id: string,
    status: "failed" | "unknown" | "cancelled",
    resultCode: CanvasExecutionResultCode,
    message: string,
    close: boolean,
  ): void {
    this.database.client.transaction(() => {
      const current = this.get(id);
      if (!current) return;
      if (current.closedAt !== null && current.status !== "unknown") return;
      const now = Date.now();
      this.patch(current, {
        status,
        resultCode,
        message,
        finishedAt: status === "unknown" ? null : now,
        closedAt: close ? (current.closedAt ?? now) : current.closedAt,
      });
    })();
  }

  /** 启动时只恢复未终结或待处理结果；从不重新发送模型请求。 */
  public recoverable(): CanvasExecution[] {
    return this.database.orm
      .select({ id: executionTable.id })
      .from(executionTable)
      .where(
        or(
          isNull(executionTable.finishedAt),
          sql`json_extract(${executionTable.metadata}, '$.phase') = 'persisting-results'`,
        ),
      )
      .all()
      .flatMap(({ id }) => {
        const value = this.get(id);
        return value ? [value] : [];
      });
  }

  /** 任意历史结果可按身份读回，业务层另行校验项目、action 和发布状态。 */
  public result(
    id: string,
  ): { execution: CanvasExecution; result: CanvasExecution["results"][number] } | null {
    const row = this.database.orm
      .select({ executionId: resultTable.executionId })
      .from(resultTable)
      .where(eq(resultTable.id, id))
      .get();
    const execution = row ? this.get(row.executionId) : null;
    const result = execution?.results.find((item) => item.id === id);
    return execution && result ? { execution, result } : null;
  }

  /** 目录保护覆盖未关闭执行及任何待对账产物；已关闭未知执行本身不继续占槽。 */
  public occupied(workflowId: string): boolean {
    if (this.active(workflowId)) return true;
    return Boolean(
      this.database.orm
        .select({ id: resultTable.id })
        .from(resultTable)
        .innerJoin(executionTable, eq(resultTable.executionId, executionTable.id))
        .where(and(eq(executionTable.workflowId, workflowId), eq(resultTable.status, "pending")))
        .get(),
    );
  }

  /** 重绑目录须核验所有已发布媒体，包括删除节点后仍保留的历史。 */
  public mediaContents(workflowId: string) {
    return this.database.orm
      .select({ content: resultTable.content, action: executionTable.action })
      .from(resultTable)
      .innerJoin(executionTable, eq(resultTable.executionId, executionTable.id))
      .where(
        and(
          eq(executionTable.workflowId, workflowId),
          inArray(executionTable.action, ["generate-image", "generate-video"]),
          eq(resultTable.status, "available"),
        ),
      )
      .all()
      .flatMap(({ content, action }) => (content ? [{ content, action }] : []));
  }

  /** 删除过且有执行历史的节点身份不能重新注册为新节点。 */
  public hasNode(workflowId: string, nodeId: string): boolean {
    return Boolean(
      this.database.orm
        .select({ id: executionTable.id })
        .from(executionTable)
        .where(and(eq(executionTable.workflowId, workflowId), eq(executionTable.nodeId, nodeId)))
        .get(),
    );
  }

  private storedMetadata(id: string): CanvasStoredExecutionMetadata | undefined {
    const row = this.database.orm
      .select({ metadata: executionTable.metadata })
      .from(executionTable)
      .where(eq(executionTable.id, id))
      .get();
    return row ? parseCanvasStoredMetadata(row.metadata) : undefined;
  }

  private patch(
    current: CanvasExecution,
    values: ExecutionPatch,
    metadata: Partial<Omit<CanvasStoredExecutionMetadata, "model">> = {},
  ): void {
    const storedMetadata = this.storedMetadata(current.executionId);
    this.database.orm
      .update(executionTable)
      .set({
        ...values,
        updatedAt: Date.now(),
        metadata: JSON.stringify({
          ...storedMetadata,
          ...metadata,
          model: current.metadata.model,
        }),
      })
      .where(eq(executionTable.id, current.executionId))
      .run();
    this.refreshSummary(current.workflowId);
  }

  private refreshSummary(workflowId: string): void {
    const active = this.database.orm
      .select({ status: executionTable.status })
      .from(executionTable)
      .where(and(eq(executionTable.workflowId, workflowId), isNull(executionTable.closedAt)))
      .get();
    const latest =
      active ??
      this.database.orm
        .select({ status: executionTable.status })
        .from(executionTable)
        .where(eq(executionTable.workflowId, workflowId))
        .orderBy(desc(executionTable.createdAt), desc(executionTable.id))
        .get();
    this.database.orm
      .update(workflowVideoTable)
      .set({ status: latest?.status ?? "idle", updatedAt: Date.now() })
      .where(eq(workflowVideoTable.id, workflowId))
      .run();
  }
}

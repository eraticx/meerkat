import type { AttachmentService } from "../../attachment/service.js";
import type { ImageGenerationRepository } from "../../image-generation/repository.js";
import { imageRequestNeedsRecovery } from "../../image-generation/reception-recovery.js";
import { SqliteImageRequestQueries } from "../../image-generation/sqlite-request-queries.js";
import { ApiServiceError } from "../../server/errors.js";
import { SessionHostContent } from "../host/host-content.js";
import { capturePiCache } from "../host/pi-cache.js";
import type { SessionRepository } from "../repository.js";
import { recoveredRunStopTarget } from "./run-recovery-stop.js";
import {
  inconsistent,
  invocationColumns,
  invocationFromRow,
  rowText,
  type RuntimeRow,
} from "../runtime/runtime-sql.js";
import { RuntimeStreamBudget } from "../runtime/runtime-stream-buffer.js";

const terminalCalls = new Set(["succeeded", "failed", "cancelled", "unknown"]);
const recoveryPage = `SELECT session_id FROM run
  WHERE session_id > ? AND status IN ('pending', 'running', 'waiting_approval', 'waiting_input', 'cancelling')
  UNION SELECT session_id FROM tool_invocation WHERE session_id > ? AND finished_at IS NULL
  ORDER BY session_id LIMIT 64`;

/**
 * 在 HTTP 开放前恢复活动 Run 及未完成调用；尚无 Run 的图片接收不纳入启动候选。
 * 仅需追加原生恢复记录时临时加载 Pi，处理后释放，不创建 AgentSession 或执行器。
 * @param repository - 提供会话元数据、正文及运行控制存储。
 * @param images - 用于恢复图片请求的持久化关联。
 * @param attachments - 用于保存恢复结果中的附件引用。
 * @param recoveryCwd - 恢复临时 Pi 时使用的有效工作目录。
 * @returns 已收口活动 Run 或调用控制事实的会话数。
 * @throws 身份、分支不一致或持久化失败时阻止开放运行时。
 */
export function recoverStartupRuns(
  repository: SessionRepository,
  images: ImageGenerationRepository,
  attachments: AttachmentService,
  recoveryCwd: string,
): number {
  const storage = repository.runtime;
  const budget = new RuntimeStreamBudget();
  let after = "";
  let recovered = 0;
  try {
    // Validate the pending subset once; every valid wait is already owned by an indexed active Run.
    if (
      storage.sql.get(`SELECT approval.id FROM tool_approval approval
      JOIN tool_invocation invocation ON invocation.id = approval.tool_invocation_id
      LEFT JOIN run ON run.session_id = invocation.session_id AND run.id = invocation.run_id
      WHERE approval.status = 'pending' AND (run.id IS NULL OR invocation.finished_at IS NOT NULL
        OR invocation.status <> 'waiting_approval' OR run.status NOT IN
        ('pending', 'running', 'waiting_approval', 'waiting_input', 'cancelling')) LIMIT 1`)
    )
      throw inconsistent("未决审批与活动 Run 或调用控制状态不一致。");
    while (true) {
      const rows = storage.sql.statement(recoveryPage).all(after, after) as RuntimeRow[];
      if (!rows.length) {
        if (storage.sql.get("SELECT id FROM tool_approval WHERE status = 'pending' LIMIT 1"))
          throw inconsistent("启动恢复后仍存在未决审批。");
        return recovered;
      }
      // Materialize only the page before modifying its candidate indexes on the same connection.
      for (const row of rows) {
        const sessionId = rowText(row, "session_id");
        after = sessionId;
        const run = storage.getActiveRun(sessionId);
        const unfinished = (
          storage.sql
            .statement(
              `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND finished_at IS NULL`,
            )
            .all(sessionId) as RuntimeRow[]
        ).map(invocationFromRow);
        if (unfinished.some((call) => !run || call.runId !== run.id))
          throw inconsistent("未完成调用不属于该会话的活动 Run。");
        if (unfinished.length && unfinished.every((call) => terminalCalls.has(call.status))) {
          for (const call of unfinished) {
            if (call.parentInvocationId !== null) throw inconsistent("已终结子调用缺少完成事实。");
            storage.queries.invocationDetail(sessionId, call.id);
          }
          storage.write((transaction) => {
            for (const call of unfinished) transaction.completeCallTree(sessionId, call.id);
          });
          unfinished.length = 0;
        }
        const metadata = repository.getSession(sessionId);
        if (!metadata) throw inconsistent("恢复候选会话缺少产品归属。");
        if (!run) throw inconsistent("恢复候选没有活动 Run。");
        const imageRequestId = new SqliteImageRequestQueries(storage, sessionId)
          .windowRequestIds([run.id])
          .values()
          .next().value;
        const recoverImageRequestId =
          imageRequestId && imageRequestNeedsRecovery(storage, sessionId, imageRequestId)
            ? imageRequestId
            : undefined;
        const stopTarget =
          run.status === "cancelling"
            ? recoveredRunStopTarget(storage, sessionId, run.id, storage.latestEntryId(sessionId))
            : null;
        if (unfinished.length || stopTarget || recoverImageRequestId) {
          const manager = repository.content.restore(sessionId, recoveryCwd);
          const content = new SessionHostContent(images, repository, attachments, {
            manager,
            budget,
            failure: () => undefined,
          });
          try {
            content.bind(
              manager,
              () => undefined,
              () => undefined,
            );
            content.runs.recoverInterrupted(
              (identity, result) => content.attachments.appendChildResult(identity, result),
              recoverImageRequestId
                ? () => content.images.recoverRequest(recoverImageRequestId)
                : undefined,
            );
            repository.refreshPiCache(sessionId, capturePiCache(manager));
          } finally {
            content.dispose();
          }
        } else {
          storage.write((transaction) =>
            transaction.transitionRun(
              sessionId,
              run.id,
              run.status,
              run.status === "cancelling" ? "cancelled" : "interrupted",
              "BACKEND_RESTARTED",
            ),
          );
        }
        if (
          storage.getActiveRun(sessionId) ||
          storage.sql.get(
            "SELECT id FROM tool_invocation WHERE session_id = ? AND finished_at IS NULL LIMIT 1",
            sessionId,
          )
        )
          throw inconsistent("启动恢复后仍存在未收口的控制事实。");
        recovered += 1;
      }
    }
  } catch (error) {
    if (error instanceof ApiServiceError) throw error;
    throw inconsistent("启动恢复失败；已保留持久记录，禁止开放运行时。");
  }
}

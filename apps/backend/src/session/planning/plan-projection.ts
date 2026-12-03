import {
  PLAN_SELECTION_ENTRY_TYPE,
  planDocumentEntrySchema,
  planSelectionEntrySchema,
  type SessionPlan,
} from "@meerkat/protocol";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import {
  NativeSessionQueries,
  type NativeBranchScope,
  type NativeEntryLink,
} from "../history/native-queries.js";
import { inconsistent, rowInteger, rowText, type RuntimeRow } from "../runtime/runtime-sql.js";

const documentScope = `session_id = ? AND run_event.entry_id IS NOT NULL
  AND run_event.type = 'custom.plan.doc'`;
const planIdentity = "data_id";
const planBranchTypes = new Set([PLAN_SELECTION_ENTRY_TYPE]);
/** One valid plan metadata revision and its immutable native record position. */
export interface PlanRevision {
  plan: SessionPlan;
  recordId: bigint;
}

/** Finds one plan's latest valid metadata without reading branch history or other plan bodies. */
export function readStoredSessionPlan(
  storage: SessionRuntimeStorage,
  sessionId: string,
  planId: string,
): SessionPlan | null {
  return readPlanRevision(storage, sessionId, planId, "DESC")?.plan ?? null;
}

/** 读取指定排序的首个索引修订；无效元数据作为存储一致性错误拒绝。 */
export function readPlanRevision(
  storage: SessionRuntimeStorage,
  sessionId: string,
  planId: string,
  order: "ASC" | "DESC",
  atRecordId = "9223372036854775807",
): PlanRevision | null {
  return readPlanRevisionChunk(storage, sessionId, planId, order, atRecordId, null, 1).revision;
}

/** 读取有界修订；超大或无效元数据直接拒绝，不回落到其他修订。 */
export function readPlanRevisionChunk(
  storage: SessionRuntimeStorage,
  sessionId: string,
  planId: string,
  order: "ASC" | "DESC",
  atRecordId: string,
  after: string | null,
  limit: number,
): { revision: PlanRevision | null; nextAfter: string | null; scanned: number } {
  if (!Number.isInteger(limit) || limit < 1 || limit > 64)
    throw inconsistent("计划修订读取范围无效。");
  // Generated metadata fits well below 4 KiB: bounded title, filename, ISO date and fixed-size identities.
  // Canonical native JSON is written by the append/import boundary; oversized metadata cannot be a valid plan.
  const metadata = `json_quote(json_extract(data_json, '$.data'))`;
  const rows = storage.sql
    .statement(
      `SELECT id AS record_id,
      CASE WHEN length(CAST(${metadata} AS BLOB)) <= 4096 THEN ${metadata} END AS metadata_json
      FROM run_event WHERE ${documentScope} AND ${planIdentity} = ? AND id <= ?
      ${after === null ? "" : `AND id ${order === "ASC" ? ">" : "<"} ?`}
      ORDER BY id ${order} LIMIT ?`,
    )
    .iterate(
      sessionId,
      planId,
      BigInt(atRecordId),
      ...(after === null ? [] : [BigInt(after)]),
      limit,
    );
  let scanned = 0;
  for (const value of rows) {
    const row = value as RuntimeRow;
    scanned += 1;
    const recordId = rowInteger(row, "record_id");
    if (typeof row["metadata_json"] !== "string") throw inconsistent("计划元数据超出读取范围。");
    const parsed = planDocumentEntrySchema.safeParse(
      JSON.parse(rowText(row, "metadata_json")) as unknown,
    );
    if (!parsed.success) throw inconsistent("计划元数据格式无效。");
    return { revision: { plan: parsed.data.plan, recordId }, nextAfter: null, scanned };
  }
  return { revision: null, nextAfter: null, scanned };
}

/** Shares one structural branch proof with images, retaining only selection locators for plan decoding. */
export function readPlanBranchScope(
  storage: SessionRuntimeStorage,
  sessionId: string,
  leafId: string | null,
): NativeBranchScope {
  return new NativeSessionQueries(storage).branchScope(sessionId, leafId, planBranchTypes);
}

/**
 * Reads only the current selection without restoring Pi or enumerating every plan/execution.
 * Newest valid branch selection wins; image projection may reuse the structural branch proof.
 */
export function readStoredSessionCurrentPlanId(
  storage: SessionRuntimeStorage,
  sessionId: string,
  leafId: string | null,
  readBranch?: () => NativeBranchScope,
): string | null {
  return storage.readView(() => {
    const hasBranchMetadata =
      leafId !== null &&
      storage.sql.get(
        `SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL
      AND run_event.type = 'custom.plan.selection' LIMIT 1`,
        sessionId,
      );
    if (!hasBranchMetadata) return null;
    const scope = readBranch?.() ?? readPlanBranchScope(storage, sessionId, leafId);
    if (scope.sessionId !== sessionId || scope.leafId !== leafId)
      throw inconsistent("计划分支身份与当前会话或叶子不一致。");
    let currentPlanId: string | null = null;
    let pending: NativeEntryLink[] = [];
    const readBatch = () => {
      if (!pending.length) return;
      const links = new Map(pending.map((link) => [link.recordId, link]));
      const rows = storage.sql.statement(
        `SELECT id AS record_id,
        CASE WHEN length(CAST(json_quote(json_extract(data_json, '$.data')) AS BLOB)) <= 4096
          THEN json_quote(json_extract(data_json, '$.data')) END AS metadata_json FROM run_event
        WHERE session_id = ? AND id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
        AND run_event.entry_id IS NOT NULL ORDER BY id DESC`,
      );
      for (const value of rows.iterate(sessionId, JSON.stringify([...links.keys()]))) {
        const row = value as RuntimeRow;
        const recordId = rowInteger(row, "record_id");
        const link = links.get(recordId.toString());
        if (!link) throw inconsistent("计划元数据超出已验证的分支范围。");
        links.delete(link.recordId);
        if (currentPlanId === null && typeof row["metadata_json"] === "string") {
          const parsed = planSelectionEntrySchema.safeParse(
            JSON.parse(rowText(row, "metadata_json")) as unknown,
          );
          if (parsed.success) currentPlanId = parsed.data.planId;
        }
      }
      if (links.size) throw inconsistent("计划分支元数据缺少已验证的原生记录。");
      pending = [];
    };
    for (const link of scope.customEntries) {
      const selection = link.type === "custom" && link.customType === PLAN_SELECTION_ENTRY_TYPE;
      if (!selection || currentPlanId !== null) continue;
      pending.push(link);
      if (pending.length === 64) readBatch();
    }
    readBatch();
    return currentPlanId;
  });
}

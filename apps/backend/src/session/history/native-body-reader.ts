import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { ApiServiceError } from "../../server/errors.js";
import { parseNativeRow } from "./native-queries.js";
import { inconsistent, rowInteger, type RuntimeRow } from "../runtime/runtime-sql.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";

const BODY_BYTE_LIMIT = 8n * 1024n * 1024n;
const BODY_BATCH_LIMIT = 64;

/** Cumulative raw JSON admission for one read operation; share across selections, never across unrelated requests. */
export class NativeBodyReadBudget {
  private bytes = 0n;

  /** Charges every actual body read before allocation; overflow leaves the offending body in SQLite. */
  public admit(length: bigint): void {
    if (length <= 0n) throw inconsistent("原生正文长度无效。");
    if (this.bytes + length > BODY_BYTE_LIMIT)
      throw new ApiServiceError(
        "STORAGE_BACKPRESSURE",
        "原生正文读取累计超出 8 MiB 预算，请按引用分片读取。",
      );
    this.bytes += length;
  }
}

/** Selects only physical identity and UTF-8 length; no native JSON crosses into JavaScript during admission. */
export function nativeBodyMetadataColumns(alias: "" | "body" = ""): string {
  const prefix = alias ? `${alias}.` : "";
  return `${prefix}id AS record_id, length(CAST(${prefix}data_json AS BLOB)) AS byte_length`;
}

/**
 * Reads one already scoped, ascending selection under an 8 MiB raw-body budget, in batches of at most 64.
 * Callers hold a read view; overflow fails before fetching the offending body, without returning a partial response.
 * A supplied budget spans several selections; decoding/DTO costs still need separate limits.
 */
export function* readBoundedNativeBodies(
  storage: SessionRuntimeStorage,
  sessionId: string,
  metadata: Iterable<unknown>,
  budget = new NativeBodyReadBudget(),
): Generator<SessionEntry> {
  let previous = 0n;
  let batch = new Map<string, string>();
  for (const value of metadata) {
    const row = value as RuntimeRow;
    const id = rowInteger(row, "record_id");
    const length = rowInteger(row, "byte_length");
    if (id <= previous || length <= 0n) throw inconsistent("原生正文定位重复、逆序或长度无效。");
    budget.admit(length);
    previous = id;
    batch.set(id.toString(), length.toString());
    if (batch.size === BODY_BATCH_LIMIT) {
      yield* readBatch(storage, sessionId, batch);
      batch = new Map();
    }
  }
  if (batch.size) yield* readBatch(storage, sessionId, batch);
}

/** Fetches only admitted immutable bodies; the SQL guard also prevents a changed larger row crossing the boundary. */
function* readBatch(
  storage: SessionRuntimeStorage,
  sessionId: string,
  batch: Map<string, string>,
): Generator<SessionEntry> {
  const locators = [...batch].map(([id, byteLength]) => ({ id, byteLength }));
  const rows = storage.sql
    .statement(
      `SELECT body.id AS record_id,
        CASE WHEN length(CAST(body.data_json AS BLOB)) = CAST(json_extract(locator.value, '$.byteLength') AS INTEGER)
          THEN body.data_json END AS data_json
       FROM json_each(?) AS locator JOIN run_event AS body
         ON body.id = CAST(json_extract(locator.value, '$.id') AS INTEGER)
       WHERE body.session_id = ? AND body.entry_id IS NOT NULL ORDER BY body.id`,
    )
    .iterate(JSON.stringify(locators), sessionId);
  for (const value of rows) {
    const row = value as RuntimeRow;
    if (
      !batch.delete(rowInteger(row, "record_id").toString()) ||
      typeof row["data_json"] !== "string"
    )
      throw inconsistent("已准入的原生正文定位或长度发生变化。");
    yield parseNativeRow(row);
  }
  if (batch.size) throw inconsistent("已准入的原生正文缺失。");
}

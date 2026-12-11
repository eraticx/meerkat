import { chmodSync, existsSync, lstatSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import BetterSqlite3 from "better-sqlite3";
import { telemetrySpanSnapshotSchema, type TelemetrySpanSnapshot } from "@meerkat/protocol";
import { TELEMETRY_FORMAT_VERSION, TELEMETRY_SCHEMA } from "./storage-schema.js";
import type { StorageRequest, StoredPage, StoredTrace } from "./storage-protocol.js";
import { milliseconds } from "./snapshot.js";
import { modelPerformanceSample, type ModelPerformanceSample } from "./model-performance.js";

const port = requirePort();
function requirePort() {
  if (!parentPort) throw new Error("TELEMETRY_WORKER_CONTEXT_MISSING");
  return parentPort;
}
function requireDatabase(): BetterSqlite3.Database {
  if (!database) throw new Error("TELEMETRY_STORAGE_UNAVAILABLE");
  return database;
}
const options = workerData as { file: string; historyDays: number; nativeBinding?: string };
/** 读取行数上限：仅限制扫描与逐行解析成本，不参与统计口径；达到上限时窗口样本可能不足。 */
const PERFORMANCE_SCAN_LIMIT = 500;
let database: BetterSqlite3.Database | undefined;
let maintenance: NodeJS.Timeout | undefined;
let cleanup: NodeJS.Immediate | undefined;
const cutoff = () => Date.now() - options.historyDays * 86_400_000;
// 结构比较忽略标识符引号和空白的等价表示。
const normalize = (sql: string) =>
  sql
    .trim()
    .replace(/;$/, "")
    .replace(/"([a-z_][a-z0-9_]*)"/giu, "$1")
    .replace(/\s+/g, " ")
    .toLowerCase();
const summaryColumns = `s.trace_id AS traceId,
  min(CASE WHEN s.parent_span_id IS NULL THEN s.span_id END) AS rootSpanId,
  min(s.start_time_ms) AS startTime, max(s.end_time_ms) AS endTime,
  count(*) AS spanCount, sum(s.status_code = 'ERROR') AS errorCount,
  sum(s.name = 'pi.model') AS modelCount, sum(s.name LIKE 'tool.%') AS toolCount`;
const sessionMatch = `EXISTS (SELECT 1 FROM telemetry_span_entity c WHERE c.trace_id = s.trace_id
  AND c.span_id = s.span_id AND c.entity_type = 'session' AND c.entity_scope = '' AND c.entity_id = ?)`;

/** 校验完整结构和双重版本标记；不兼容结构在写入前拒绝。 */
function assertSchema(db: BetterSqlite3.Database, schema: string, version: number): void {
  const objects = db
    .prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")
    .all() as { sql: string }[];
  const expected = schema.split(";").map(normalize).filter(Boolean).sort();
  const actual = objects.map(({ sql }) => normalize(sql)).sort();
  if (
    db.pragma("user_version", { simple: true }) !== version ||
    JSON.stringify(expected) !== JSON.stringify(actual) ||
    db.prepare("SELECT count(*) FROM telemetry_metadata").pluck().get() !== 1 ||
    db
      .prepare("SELECT format_version FROM telemetry_metadata WHERE singleton = 1")
      .pluck()
      .get() !== version
  )
    throw new Error("TELEMETRY_FORMAT_INVALID");
}

/** 独立初始化并校验当前结构；不兼容格式或损坏文件保留原样。 */
function open(): void {
  const exists = existsSync(options.file);
  if (exists && (!lstatSync(options.file).isFile() || lstatSync(options.file).isSymbolicLink()))
    throw new Error("TELEMETRY_FORMAT_INVALID");
  const db = (database = new BetterSqlite3(options.file, {
    timeout: 100,
    ...(options.nativeBinding ? { nativeBinding: options.nativeBinding } : {}),
  }));
  if (process.platform !== "win32") chmodSync(options.file, 0o600);
  db.pragma("foreign_keys = ON");
  const version = db.pragma("user_version", { simple: true });
  const objects = db
    .prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")
    .all() as { sql: string }[];
  if (!exists && version === 0 && objects.length === 0) {
    db.transaction(() => {
      db.exec(TELEMETRY_SCHEMA);
      db.prepare("INSERT INTO telemetry_metadata VALUES (1, ?, ?)").run(
        TELEMETRY_FORMAT_VERSION,
        Date.now(),
      );
      db.pragma(`user_version = ${TELEMETRY_FORMAT_VERSION}`);
    })();
  } else {
    assertSchema(db, TELEMETRY_SCHEMA, TELEMETRY_FORMAT_VERSION);
  }
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  maintain();
  maintenance = setInterval(maintain, 60_000);
  maintenance.unref();
}

/** 每批事实、摘要和关联同事务写入；重复 Span 不更新首次落盘时间和统计。 */
function write(input: TelemetrySpanSnapshot[]): void {
  if (input.length > 128) throw new Error("TELEMETRY_BATCH_INVALID");
  const db = requireDatabase();
  const received = Date.now();
  const insert = db.prepare(
    "INSERT INTO telemetry_span VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(trace_id, span_id) DO NOTHING",
  );
  const insertEntity = db.prepare(
    "INSERT INTO telemetry_span_entity VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
  );
  const summarize = db.prepare(`INSERT INTO telemetry_trace VALUES (?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(trace_id) DO UPDATE SET root_span_id = coalesce(telemetry_trace.root_span_id, excluded.root_span_id),
    start_time_ms = min(telemetry_trace.start_time_ms, excluded.start_time_ms),
    end_time_ms = max(telemetry_trace.end_time_ms, excluded.end_time_ms),
    last_received_at_ms = excluded.last_received_at_ms,
    span_count = telemetry_trace.span_count + 1, error_count = telemetry_trace.error_count + excluded.error_count`);
  db.transaction(() => {
    for (const value of input) {
      const span = telemetrySpanSnapshotSchema.parse(value);
      if (!span.endTime) throw new Error("TELEMETRY_BATCH_INVALID");
      const { traceId, spanId } = span.context;
      const start = milliseconds(span.startTime),
        end = milliseconds(span.endTime);
      const json = JSON.stringify(span);
      if (Buffer.byteLength(json) > 32 * 1024) throw new Error("TELEMETRY_BATCH_INVALID");
      if (
        !insert.run(
          traceId,
          spanId,
          span.parentContext?.spanId ?? null,
          span.name,
          span.kind,
          span.status.code,
          start,
          end,
          received,
          json,
        ).changes
      )
        continue;
      const session = span.attributes["meerkat.session.id"];
      if (typeof session === "string") {
        insertEntity.run(traceId, spanId, "session", "", session);
        for (const [type, key] of [
          ["entry", "pi.entry.id"],
          ["entry", "pi.assistant_entry.id"],
          ["tool", "pi.tool.call_id"],
        ] as const) {
          const id = span.attributes[key];
          if (typeof id === "string" && id) insertEntity.run(traceId, spanId, type, session, id);
        }
      }
      summarize.run(
        traceId,
        span.parentContext ? null : spanId,
        start,
        end,
        received,
        span.status.code === "ERROR" ? 1 : 0,
      );
    }
  })();
}

/** 按当前保留窗口查询，物理清理尚未完成也不会返回过期记录。 */
function list(input: Extract<StorageRequest, { method: "list" }>): StoredTrace[] {
  const boundary = input.before;
  const rows = requireDatabase()
    .prepare(
      `SELECT ${summaryColumns} FROM telemetry_span_entity c
    JOIN telemetry_span s ON s.trace_id = c.trace_id AND s.span_id = c.span_id
    WHERE s.received_at_ms > ? AND c.entity_type = 'session' AND c.entity_scope = '' AND c.entity_id = ?
    AND s.trace_id NOT IN (SELECT value FROM json_each(?)) GROUP BY s.trace_id
    ${boundary ? "HAVING (min(s.start_time_ms) < ? OR (min(s.start_time_ms) = ? AND s.trace_id < ?))" : ""}
    ORDER BY startTime DESC, s.trace_id DESC LIMIT ?`,
    )
    .all(
      cutoff(),
      input.sessionId,
      JSON.stringify(input.memoryTraceIds),
      ...(boundary ? [boundary[0], boundary[0], boundary[1]] : []),
      input.limit + 1,
    ) as StoredTrace[];
  // 内存中的根 Span 可能早于已落盘子 Span，合并后再按真实已观察起点分页。
  const missing = input.memoryTraceIds.filter((id) => !rows.some((row) => row.traceId === id));
  if (missing.length) {
    const extra = requireDatabase()
      .prepare(
        `SELECT ${summaryColumns} FROM telemetry_span s
      WHERE s.received_at_ms > ? AND ${sessionMatch} AND s.trace_id IN (SELECT value FROM json_each(?)) GROUP BY s.trace_id`,
      )
      .all(cutoff(), input.sessionId, JSON.stringify(missing)) as StoredTrace[];
    rows.push(...extra);
  }
  return rows;
}

function tracePage(input: Extract<StorageRequest, { method: "trace" }>): StoredPage {
  const db = requireDatabase(),
    expires = cutoff(),
    boundary = input.after;
  const summary = db
    .prepare(
      `SELECT ${summaryColumns} FROM telemetry_span s
    WHERE s.received_at_ms > ? AND s.trace_id = ? AND ${sessionMatch} GROUP BY s.trace_id`,
    )
    .get(expires, input.traceId, input.sessionId) as StoredTrace | undefined;
  const rows = db
    .prepare(
      `SELECT s.snapshot_json AS snapshot FROM telemetry_span s
    WHERE s.received_at_ms > ? AND s.trace_id = ? AND ${sessionMatch}
    ${boundary ? "AND (s.start_time_ms > ? OR (s.start_time_ms = ? AND s.span_id > ?))" : ""}
    ORDER BY s.start_time_ms, s.span_id LIMIT ?`,
    )
    .all(
      expires,
      input.traceId,
      input.sessionId,
      ...(boundary ? [boundary[0], boundary[0], boundary[1]] : []),
      input.limit + 1,
    ) as { snapshot: string }[];
  const known = db
    .prepare(
      `SELECT s.trace_id || ':' || s.span_id AS key FROM telemetry_span s
    WHERE s.received_at_ms > ? AND s.trace_id = ? AND ${sessionMatch}
    AND s.trace_id || ':' || s.span_id IN (SELECT value FROM json_each(?))`,
    )
    .all(expires, input.traceId, input.sessionId, JSON.stringify(input.memoryKeys)) as {
    key: string;
  }[];
  return {
    summary: summary ?? null,
    spans: rows.map((row) => JSON.parse(row.snapshot) as TelemetrySpanSnapshot),
    knownKeys: known.map((row) => row.key),
  };
}

/**
 * 返回最近 limit 个有效模型样本（按 Span 开始时间降序），跳过调用方内存中已存在的 Span。
 * 读取行数上限只限制扫描与解析成本，不改变统计口径；达到上限时返回样本可能不足 limit。
 */
function performance(
  input: Extract<StorageRequest, { method: "performance" }>,
): ModelPerformanceSample[] {
  const keys = new Set(input.memoryKeys);
  const samples: ModelPerformanceSample[] = [];
  const rows = requireDatabase()
    .prepare(
      `SELECT span.snapshot_json AS snapshot FROM telemetry_span_entity AS entity
    JOIN telemetry_span AS span
      ON span.trace_id = entity.trace_id AND span.span_id = entity.span_id
    WHERE entity.entity_type = 'session' AND entity.entity_scope = '' AND entity.entity_id = ?
      AND span.received_at_ms > ? AND span.name = 'pi.model' AND span.status_code <> 'ERROR'
    ORDER BY span.start_time_ms DESC LIMIT ?`,
    )
    .iterate(input.sessionId, cutoff(), PERFORMANCE_SCAN_LIMIT);
  for (const row of rows) {
    if (samples.length >= input.limit) break;
    const span = JSON.parse((row as { snapshot: string }).snapshot) as TelemetrySpanSnapshot;
    if (keys.has(`${span.context.traceId}:${span.context.spanId}`)) continue;
    const sample = modelPerformanceSample(span);
    if (sample) samples.push(sample);
  }
  return samples;
}

/** 小批次清理后重建受影响摘要，父节点缺失时不补造记录。 */
function maintain(): void {
  if (!database || cleanup) return;
  try {
    const db = database;
    const expired = db
      .prepare(
        "SELECT trace_id AS traceId, span_id AS spanId FROM telemetry_span WHERE received_at_ms <= ? ORDER BY received_at_ms, trace_id, span_id LIMIT 256",
      )
      .all(cutoff()) as { traceId: string; spanId: string }[];
    db.transaction(() => {
      for (const row of expired)
        db.prepare("DELETE FROM telemetry_span WHERE trace_id = ? AND span_id = ?").run(
          row.traceId,
          row.spanId,
        );
      for (const id of new Set(expired.map((row) => row.traceId))) {
        db.prepare("DELETE FROM telemetry_trace WHERE trace_id = ?").run(id);
        db.prepare(
          `INSERT INTO telemetry_trace SELECT trace_id, min(CASE WHEN parent_span_id IS NULL THEN span_id END),
          min(start_time_ms), max(end_time_ms), max(received_at_ms), count(*), sum(status_code = 'ERROR')
          FROM telemetry_span WHERE trace_id = ? GROUP BY trace_id`,
        ).run(id);
      }
    })();
    if (expired.length === 256)
      cleanup = setImmediate(() => {
        cleanup = undefined;
        maintain();
      });
    else db.pragma("wal_checkpoint(PASSIVE)");
  } catch {
    port.postMessage({ diagnostic: "TELEMETRY_CLEANUP_FAILED" });
  }
}

try {
  open();
  port.postMessage({ ready: true });
} catch {
  database?.close();
  database = undefined;
  port.postMessage({ ready: false });
  port.close();
}

port.on("message", ({ id, request }: { id: number; request: StorageRequest }) => {
  try {
    if (!database) throw new Error("TELEMETRY_STORAGE_UNAVAILABLE");
    let value: unknown;
    switch (request.method) {
      case "write":
        write(request.spans);
        break;
      case "list":
        value = list(request);
        break;
      case "trace":
        value = tracePage(request);
        break;
      case "performance":
        value = performance(request);
        break;
      case "reference": {
        const row = database
          .prepare(
            `SELECT s.snapshot_json AS snapshot FROM telemetry_span s
          WHERE s.received_at_ms > ? AND s.trace_id = ? AND s.span_id = ? AND ${sessionMatch}`,
          )
          .get(cutoff(), request.traceId, request.spanId, request.sessionId) as
          { snapshot: string } | undefined;
        value = row ? (JSON.parse(row.snapshot) as TelemetrySpanSnapshot).attributes : null;
        break;
      }
      case "close":
        if (maintenance) clearInterval(maintenance);
        if (cleanup) clearImmediate(cleanup);
        database.close();
        database = undefined;
        break;
    }
    port.postMessage({ id, value });
    if (request.method === "close") port.close();
  } catch {
    port.postMessage({ id, failed: true });
  }
});

import type BetterSqlite3 from "better-sqlite3";
import type { TelemetrySpanSnapshot } from "@meerkat/protocol";
import {
  addModelPerformance,
  emptyModelPerformance,
  type ModelPerformanceTotals,
} from "./model-performance.js";

interface SessionTotals {
  totals: ModelPerformanceTotals;
  expiresAt: number;
}

/** Bounded worker-local aggregates; snapshots are read once per cold/expired Session, never per frame. */
export class ModelPerformanceStore {
  private readonly sessions = new Map<string, SessionTotals>();

  public constructor(
    private readonly database: () => BetterSqlite3.Database,
    private readonly retentionMs: number,
  ) {}

  /** Updates warm aggregates only after the corresponding immutable spans have committed. */
  public committed(spans: readonly TelemetrySpanSnapshot[], receivedAt: number): void {
    for (const span of spans) {
      const session = span.attributes["meerkat.session.id"];
      if (typeof session !== "string" || span.name !== "pi.model") continue;
      const cached = this.sessions.get(session);
      if (!cached || cached.expiresAt <= receivedAt) continue;
      addModelPerformance(cached.totals, span);
      cached.expiresAt = Math.min(cached.expiresAt, receivedAt + this.retentionMs);
    }
  }

  /** Returns stored totals excluding the caller's bounded in-memory copies, without double counting. */
  public read(sessionId: string, memoryKeys: readonly string[]): ModelPerformanceTotals {
    const now = Date.now();
    let cached = this.sessions.get(sessionId);
    if (!cached || cached.expiresAt <= now) cached = this.load(sessionId, now);
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, cached);
    if (this.sessions.size > 128) {
      const oldest = this.sessions.keys().next().value;
      if (oldest !== undefined) this.sessions.delete(oldest);
    }
    const totals = { ...cached.totals };
    if (memoryKeys.length) {
      const keys = [...new Set(memoryKeys)].map((key) => key.split(":"));
      const rows = this.database()
        .prepare(
          `SELECT span.snapshot_json AS snapshot FROM json_each(?) AS requested
          JOIN telemetry_span AS span
            ON span.trace_id = json_extract(requested.value, '$[0]')
            AND span.span_id = json_extract(requested.value, '$[1]')
          WHERE span.name = 'pi.model' AND span.received_at_ms > ?
            AND EXISTS (SELECT 1 FROM telemetry_span_entity AS entity
              WHERE entity.trace_id = span.trace_id AND entity.span_id = span.span_id
                AND entity.entity_type = 'session' AND entity.entity_scope = '' AND entity.entity_id = ?)`,
        )
        .iterate(JSON.stringify(keys), now - this.retentionMs, sessionId);
      for (const row of rows) {
        const { snapshot } = row as { snapshot: string };
        const duplicate = emptyModelPerformance();
        addModelPerformance(duplicate, JSON.parse(snapshot) as TelemetrySpanSnapshot);
        totals.firstTokenTotalMs -= duplicate.firstTokenTotalMs;
        totals.firstTokenCount -= duplicate.firstTokenCount;
        totals.generationMs -= duplicate.generationMs;
        totals.outputTokens -= duplicate.outputTokens;
      }
    }
    // Floating-point subtraction of duplicate durations must not expose negative display values.
    for (const key of Object.keys(totals) as (keyof ModelPerformanceTotals)[])
      totals[key] = Math.max(0, totals[key]);
    return totals;
  }

  private load(sessionId: string, now: number): SessionTotals {
    const rows = this.database()
      .prepare(
        `SELECT span.snapshot_json AS snapshot, span.received_at_ms AS receivedAt
        FROM telemetry_span_entity AS entity JOIN telemetry_span AS span
          ON span.trace_id = entity.trace_id AND span.span_id = entity.span_id
        WHERE entity.entity_type = 'session' AND entity.entity_scope = '' AND entity.entity_id = ?
          AND span.received_at_ms > ? AND span.name = 'pi.model'`,
      )
      .iterate(sessionId, now - this.retentionMs);
    const value: SessionTotals = { totals: emptyModelPerformance(), expiresAt: Infinity };
    for (const row of rows) {
      const { snapshot, receivedAt } = row as { snapshot: string; receivedAt: number };
      addModelPerformance(value.totals, JSON.parse(snapshot) as TelemetrySpanSnapshot);
      value.expiresAt = Math.min(value.expiresAt, receivedAt + this.retentionMs);
    }
    return value;
  }
}

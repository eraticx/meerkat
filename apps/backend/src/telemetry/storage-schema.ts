/** 观测库初始格式 v1；仅支持当前结构，不转换历史数据。 */
export const TELEMETRY_FORMAT_VERSION = 1;

/** 当前观测库 DDL；单行元数据及 Span 格式由 Worker 写入边界校验。 */
export const TELEMETRY_SCHEMA = `
CREATE TABLE telemetry_metadata (
  singleton INTEGER PRIMARY KEY,
  format_version INTEGER NOT NULL, created_at_ms INTEGER NOT NULL
);
CREATE TABLE telemetry_span (
  trace_id TEXT NOT NULL, span_id TEXT NOT NULL, parent_span_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  status_code TEXT NOT NULL,
  start_time_ms REAL NOT NULL, end_time_ms REAL NOT NULL,
  received_at_ms INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  PRIMARY KEY (trace_id, span_id)
);
CREATE TABLE telemetry_trace (
  trace_id TEXT PRIMARY KEY NOT NULL, root_span_id TEXT,
  start_time_ms REAL NOT NULL, end_time_ms REAL NOT NULL,
  last_received_at_ms INTEGER NOT NULL, span_count INTEGER NOT NULL, error_count INTEGER NOT NULL
);
CREATE TABLE telemetry_span_entity (
  trace_id TEXT NOT NULL, span_id TEXT NOT NULL,
  entity_type TEXT NOT NULL, entity_scope TEXT NOT NULL, entity_id TEXT NOT NULL,
  PRIMARY KEY (trace_id, span_id, entity_type, entity_scope, entity_id),
  FOREIGN KEY (trace_id, span_id) REFERENCES telemetry_span(trace_id, span_id) ON DELETE CASCADE
);
CREATE INDEX telemetry_span_start_idx ON telemetry_span(trace_id, start_time_ms, span_id);
CREATE INDEX telemetry_span_received_idx ON telemetry_span(received_at_ms, trace_id, span_id);
CREATE INDEX telemetry_span_entity_lookup_idx ON telemetry_span_entity(entity_type, entity_scope, entity_id, trace_id, span_id);
`;

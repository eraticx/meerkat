import type { TelemetrySpanSnapshot } from "@meerkat/protocol";

/** 排序游标包含时间及唯一标识，不能仅使用时间戳分页。 */
export type Boundary = [time: number, id: string];
export interface StoredTrace {
  traceId: string;
  rootSpanId: string | null;
  startTime: number;
  endTime: number;
  spanCount: number;
  errorCount: number;
  modelCount: number;
  toolCount: number;
}
export interface StoredPage {
  summary: StoredTrace | null;
  spans: TelemetrySpanSnapshot[];
  knownKeys: string[];
}
/** Worker 仅接收版本化快照及受限查询，不接收 SDK 对象或数据库连接。 */
export type StorageRequest =
  | { method: "write"; spans: TelemetrySpanSnapshot[] }
  | {
      method: "list";
      sessionId: string;
      before: Boundary | null;
      limit: number;
      memoryTraceIds: string[];
    }
  | {
      method: "trace";
      sessionId: string;
      traceId: string;
      after: Boundary | null;
      limit: number;
      memoryKeys: string[];
    }
  | { method: "performance"; sessionId: string; limit: number; memoryKeys: string[] }
  | { method: "reference"; sessionId: string; traceId: string; spanId: string }
  | { method: "close" };

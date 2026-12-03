import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace";
import { exportedSnapshot } from "./snapshot.js";
import type { TelemetryStorageClient } from "./storage-client.js";

/** 标准 Exporter 只提交当前批次，Worker 确认事务提交后才报告成功，不另设队列。 */
export class LocalSpanExporter implements SpanExporter {
  public constructor(private readonly storage: TelemetryStorageClient) {}
  public export(spans: ReadableSpan[], callback: (result: ExportResult) => void): void {
    void this.storage.request({ method: "write", spans: spans.map(exportedSnapshot) }).then(
      () => callback({ code: ExportResultCode.SUCCESS }),
      () => callback({ code: ExportResultCode.FAILED }),
    );
  }
  public shutdown(): Promise<void> {
    return this.storage.close();
  }
}

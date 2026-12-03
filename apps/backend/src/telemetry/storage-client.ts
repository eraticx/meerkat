import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import type { TelemetryStatus } from "@meerkat/protocol";
import type { StorageRequest } from "./storage-protocol.js";

/** Worker RPC 有超时和并发上限；观察失败仅降级，不向业务传播存储异常。 */
export class TelemetryStorageClient {
  private worker: Worker | undefined;
  private sequence = 0;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: () => void; timer: NodeJS.Timeout }
  >();
  public state: TelemetryStatus["storage"] = "starting";
  public reasonCode: string | null = null;
  private opening: Promise<void> | undefined;
  private closed = false;

  public constructor(
    private readonly options: { file: string; historyDays: number; enabled: boolean },
    private readonly diagnostic: (code: string) => void,
  ) {}

  /** 启动失败保留原库并记录降级，返回的 Promise 总会完成。 */
  public start(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (!this.options.enabled && !existsSync(this.options.file)) {
      this.state = "absent";
      return Promise.resolve();
    }
    this.opening ??= new Promise<void>((resolve) => {
      let ready = false;
      const done = (available: boolean) => {
        if (ready) return;
        ready = true;
        clearTimeout(timer);
        if (available && !this.closed) this.state = "available";
        else this.fail("TELEMETRY_STORAGE_UNAVAILABLE");
        resolve();
      };
      const timer = setTimeout(() => {
        done(false);
        void this.worker?.terminate();
      }, 5_000);
      try {
        this.worker = new Worker(
          new URL(
            import.meta.url.endsWith(".ts") ? "./telemetry-worker.ts" : "./telemetry-worker.js",
            import.meta.url,
          ),
          {
            // 上游配置可能附带诊断回调，只传递 Worker 所需的可克隆字段。
            workerData: {
              file: this.options.file,
              historyDays: this.options.historyDays,
              nativeBinding: process.env["MEERKAT_SQLITE_BINDING"]?.trim(),
            },
            execArgv: process.execArgv.filter((arg) => arg !== "--watch"),
          },
        );
        this.worker.on(
          "message",
          (message: {
            ready?: boolean;
            id?: number;
            failed?: boolean;
            value?: unknown;
            diagnostic?: string;
          }) => {
            if (typeof message.ready === "boolean") {
              done(message.ready);
              return;
            }
            if (message.diagnostic) {
              this.diagnostic("TELEMETRY_CLEANUP_FAILED");
              return;
            }
            if (message.id === undefined) return;
            const pending = this.pending.get(message.id);
            if (!pending) return;
            clearTimeout(pending.timer);
            this.pending.delete(message.id);
            if (message.failed) {
              pending.reject();
              this.fail("TELEMETRY_STORAGE_FAILED");
            } else pending.resolve(message.value);
          },
        );
        this.worker.on("error", () => {
          this.fail("TELEMETRY_WORKER_FAILED");
          done(false);
        });
        this.worker.on("exit", () => {
          if (!this.closed) this.fail("TELEMETRY_WORKER_EXITED");
          done(false);
        });
      } catch {
        done(false);
      }
    });
    return this.opening;
  }

  /** RPC 仅供观测管线使用；最多 8 个读请求，保留写入和关闭所需容量。 */
  public async request<T>(request: StorageRequest): Promise<T> {
    await this.start();
    const worker = this.worker;
    if (
      this.state !== "available" ||
      !worker ||
      this.pending.size >= (request.method === "write" || request.method === "close" ? 16 : 8)
    )
      throw new Error("TELEMETRY_UNAVAILABLE");
    return new Promise<T>((resolve, reject) => {
      const id = ++this.sequence;
      const fail = () => reject(new Error("TELEMETRY_STORAGE_FAILED"));
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail();
        this.fail("TELEMETRY_STORAGE_TIMEOUT");
        void this.worker?.terminate();
      }, 3_000);
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject: fail, timer });
      try {
        worker.postMessage({ id, request });
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        fail();
        this.fail("TELEMETRY_WORKER_FAILED");
      }
    });
  }

  /** 限时关闭并等待 Worker 退出；异常或超时后仍主动终止线程。 */
  public async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.state === "available") await this.request({ method: "close" });
    } catch {
      /* 关闭失败仍回收 Worker。 */
    } finally {
      await this.worker?.terminate();
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject();
      }
      this.pending.clear();
      this.state = "closed";
    }
  }

  private fail(code: string): void {
    if (this.closed || this.state === "unavailable") return;
    this.state = "unavailable";
    this.reasonCode = code;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject();
    }
    this.pending.clear();
    this.diagnostic(code);
  }
}

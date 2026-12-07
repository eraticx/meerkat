import {
  BACKEND_LOG_FALLBACK_PREFIX,
  BACKEND_STARTUP_DIAGNOSTIC_PREFIX,
  type BackendLogFallbackNotice,
} from "@meerkat/protocol";
import { logDiagnostic } from "./record.js";

const NOTICE_INTERVAL_MS = 1_000;

export interface LogFault {
  readonly reason: NonNullable<BackendLogFallbackNotice["reason"]>;
  readonly code?: string;
}

/** Coalesces sink health into at most one pending notice and one bounded ERROR excerpt. */
export class RuntimeLogFallback {
  private ready = false;
  private fault: LogFault | undefined;
  private unwritten = 0;
  private unconfirmed = 0;
  private diagnostic: string | undefined;
  private dirty = false;
  private timer: NodeJS.Timeout | undefined;
  private lastNoticeAt = -Infinity;
  private lastTerminalErrorAt = -Infinity;

  public constructor(private readonly managedSidecar: boolean) {}

  /** Ends the startup diagnostic phase when the managed Backend emits READY. */
  public markReady(): void {
    this.ready = true;
  }

  /** Ordinary terminal summaries are only for standalone runs and the managed startup phase. */
  public wantsTerminalError(): boolean {
    return (
      (!this.managedSidecar || !this.ready) &&
      performance.now() - this.lastTerminalErrorAt >= NOTICE_INTERVAL_MS
    );
  }

  /** Sends one encoded ERROR excerpt through the process's ordinary stderr stream. */
  public terminalError(record: Buffer): void {
    this.lastTerminalErrorAt = performance.now();
    const prefix = this.managedSidecar ? BACKEND_STARTUP_DIAGNOSTIC_PREFIX : "";
    writeStderr(prefix + logDiagnostic(record) + "\n");
  }

  /** Allows one ERROR sample per pending sidecar notice. */
  public wantsDiagnostic(): boolean {
    return this.managedSidecar && this.diagnostic === undefined;
  }

  /** Counts records discarded before writing and records with an uncertain write outcome. */
  public loss(dropped: number, unconfirmed: number, fault?: LogFault, sample?: Buffer): void {
    this.unwritten += dropped + unconfirmed;
    this.unconfirmed += unconfirmed;
    if (fault && (fault.reason !== "queue_full" || !this.fault)) this.fault = fault;
    if (sample && this.diagnostic === undefined) this.diagnostic = logDiagnostic(sample);
    this.schedule();
  }

  /** Reports disk recovery on an append and queue recovery once the backlog drains. */
  public recover(queueDrained: boolean): { unwritten: number; unconfirmed: number } | undefined {
    if (!this.fault || (this.fault.reason === "queue_full" && !queueDrained)) return undefined;
    this.fault = undefined;
    this.schedule();
    return { unwritten: this.unwritten, unconfirmed: this.unconfirmed };
  }

  /** Makes at most one final best-effort send before process exit. */
  public close(): void {
    clearTimeout(this.timer);
    this.publish(true);
  }

  private schedule(): void {
    this.dirty = true;
    if (this.timer) return;
    const remaining = NOTICE_INTERVAL_MS - (performance.now() - this.lastNoticeAt);
    if (remaining <= 0) this.publish();
    else {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.publish();
      }, remaining).unref();
    }
  }

  private publish(final = false): void {
    if (!this.dirty) return;
    this.lastNoticeAt = performance.now();
    const notice: BackendLogFallbackNotice = {
      state: this.fault ? "degraded" : "recovered",
      unwritten: this.unwritten,
      unconfirmed: this.unconfirmed,
      ...this.fault,
      line: this.diagnostic,
    };
    const details = this.fault
      ? ` reason=${this.fault.reason}${this.fault.code ? ` code=${this.fault.code}` : ""}`
      : "";
    const message = this.managedSidecar
      ? BACKEND_LOG_FALLBACK_PREFIX + JSON.stringify(notice)
      : `[meerkat] Runtime logging ${notice.state} | unwritten=${notice.unwritten} unconfirmed=${notice.unconfirmed}${details}`;
    if (!writeStderr(message + "\n") && !final) {
      this.schedule();
      return;
    }
    this.dirty = false;
    this.diagnostic = undefined;
  }
}

let stderr: typeof process.stderr | undefined;

/** Returns false when stream backpressure prevented admission of this notice. */
function writeStderr(text: string): boolean {
  try {
    if (!stderr) {
      stderr = process.stderr;
      // A closed parent pipe may fail asynchronously after write() returns.
      stderr.on("error", () => undefined);
    }
    if (stderr.destroyed || stderr.writableEnded) return true;
    if (stderr.writableNeedDrain) return false;
    stderr.write(text);
  } catch {
    // Stderr is best effort and must not recurse into the file writer.
  }
  return true;
}

import type { AgentSessionEvent, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  compactUuidSchema,
  configuredModelIdSchema,
  CONTINUATION_ENTRY_TYPE,
  PLAN_EXECUTION_ENTRY_TYPE,
} from "@meerkat/protocol";
import { modelRequestHttpStatus } from "../../model/request-diagnostics.js";

type ModelFailure = {
  readonly providerId: string | undefined;
  readonly modelId: string | undefined;
  readonly providerStatusCode: number | undefined;
};

/** Tracks acceptance and response targets incrementally from this operation's committed Entries. */
export class ResponseOperation {
  public accepted = false;
  /** Once the caller has received a response, the Host owns all subsequent failure reporting. */
  public receiptPublished = false;
  public abortRequested = false;
  /** Pi 的最终取消状态暂存到 Host 完成持久化收尾后再向客户端发布。 */
  public settledEvent: Extract<AgentSessionEvent, { type: "agent_settled" }> | null = null;
  public abortPromise: Promise<void> | null = null;
  public readonly done: Promise<void>;
  private resolve!: () => void;
  private reject!: (error: unknown) => void;
  private lastAssistant: { id: string; stopReason: string } | null = null;
  private modelFailureDetails: ModelFailure | undefined;
  private lastMarkerId: string | null = null;

  public constructor() {
    this.done = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    void this.done.catch(() => undefined);
  }

  /** 仅已成功追加的输入/标记接受本次操作，不能借用此前回复。 */
  public appended(entry: SessionEntry): void {
    if (entry.type === "message" && entry.message.role === "user") {
      this.lastAssistant = null;
      this.modelFailureDetails = undefined;
      this.lastMarkerId = null;
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      this.lastAssistant = { id: entry.id, stopReason: entry.message.stopReason };
      this.modelFailureDetails = undefined;
      if (entry.message.stopReason === "error") {
        this.modelFailureDetails = {
          providerId: compactUuidSchema.safeParse(entry.message.provider).data,
          modelId: configuredModelIdSchema.safeParse(entry.message.model).data,
          providerStatusCode: modelRequestHttpStatus(entry.message.errorMessage),
        };
      }
    } else if (
      entry.type === "custom_message" &&
      (entry.customType === CONTINUATION_ENTRY_TYPE ||
        entry.customType === PLAN_EXECUTION_ENTRY_TYPE)
    ) {
      this.lastMarkerId = entry.id;
    }
    if (
      (entry.type === "message" && entry.message.role === "user") ||
      (entry.type === "custom_message" &&
        (entry.customType === CONTINUATION_ENTRY_TYPE ||
          entry.customType === PLAN_EXECUTION_ENTRY_TYPE))
    )
      this.accepted = true;
  }

  /** The Run owner commits this response's stop marker together with its terminal control facts. */
  public get stopTargetEntryId(): string | null {
    return this.abortRequested && this.accepted
      ? (this.lastAssistant?.id ?? this.lastMarkerId)
      : null;
  }

  /** 判断最终持久化 Assistant；Pi Promise resolve 不代表模型执行成功。 */
  public failed(): boolean {
    return this.lastAssistant?.stopReason === "error";
  }

  /** Safe identifiers and status from the latest committed Assistant error, if any. */
  public get modelFailure(): ModelFailure | undefined {
    return this.modelFailureDetails;
  }

  /** 所有持久化收尾完成后，解除 abort HTTP 等待。 */
  public finish(error?: unknown): void {
    if (error === undefined) this.resolve();
    else this.reject(error);
  }
}

import { randomUUID } from "node:crypto";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  IMAGE_REQUEST_RECEPTION,
  imageReceptionSchema,
  type ImageReception,
} from "@meerkat/protocol";
import type { ImageRequestHistory } from "./request-history.js";

export type { ImageReception };

/** 接收控制事实通过原生 Custom Entry 保存到 SQLite，内存关联由追加观察器维护。 */
export class ImageRequestReceptions {
  public constructor(
    private readonly manager: SessionManager,
    private readonly history: ImageRequestHistory,
  ) {}

  /** 按当前会话请求 ID 查询控制事实，不把分叉继承记录当作本地请求。 */
  public get(requestId: string): ImageReception | null {
    this.history.refresh();
    return this.history.receptions.get(requestId) ?? null;
  }

  /** 返回当前会话全部轻量身份；不包含检查点或图片结果详情。 */
  public list(): ImageReception[] {
    this.history.refresh();
    return [...this.history.receptions.values()];
  }

  /** 仅新请求或同指纹的未接收请求可预留；新尝试不重置已接收身份。 */
  public reserve(requestId: string, fingerprint: string): ImageReception {
    const previous = this.get(requestId);
    if (
      previous &&
      (previous.acceptance !== "not_accepted" || previous.fingerprint !== fingerprint)
    )
      throw new Error("Image request cannot be reserved again.");
    const row: ImageReception = {
      version: 1,
      sessionId: this.manager.getSessionId(),
      requestId,
      fingerprint,
      attemptId: randomUUID().replaceAll("-", ""),
      acceptance: "receiving",
      intentEntryId: null,
      userEntryId: null,
      toolCallId: null,
      stopped: false,
    };
    this.write(row);
    return row;
  }

  /** 修复精确 intent/User 关联；接受事实落盘后才可返回回执。 */
  public accept(
    row: Pick<ImageReception, "sessionId" | "requestId" | "attemptId" | "fingerprint">,
    intentEntryId: string,
    userEntryId: string,
  ): void {
    const previous = this.get(row.requestId);
    if (
      !previous ||
      row.sessionId !== this.manager.getSessionId() ||
      previous.fingerprint !== row.fingerprint ||
      previous.acceptance === "inconsistent" ||
      (previous.acceptance === "accepted" &&
        (previous.attemptId !== row.attemptId ||
          previous.intentEntryId !== intentEntryId ||
          previous.userEntryId !== userEntryId))
    )
      throw new Error("Image request reception is inconsistent.");
    this.write({
      ...previous,
      attemptId: row.attemptId,
      intentEntryId,
      userEntryId,
      acceptance: "accepted",
    });
  }

  /** 追加接收结论；不一致身份不得在后续对账中自动恢复为可执行状态。 */
  public setAcceptance(requestId: string, acceptance: ImageReception["acceptance"]): void {
    const row = this.get(requestId);
    if (!row) throw new Error("Image request reception is unavailable.");
    if (row.acceptance === "inconsistent" && acceptance !== "inconsistent")
      throw new Error("Image request reception is inconsistent.");
    this.write({ ...row, acceptance });
  }

  /** 在供应商调用前持久化唯一消费；已消费、未接受或已停止的请求均拒绝执行。 */
  public consume(requestId: string, toolCallId: string, toolInvocationId: string): void {
    const row = this.get(requestId);
    if (!row || row.acceptance !== "accepted" || row.toolCallId || row.stopped)
      throw new Error("Image request was not accepted.");
    this.write({ ...row, toolCallId, toolInvocationId });
  }

  /** 先记录停止意图再由 Host 发送取消信号；不推断供应商是否实际取消。 */
  public stop(requestId: string): void {
    const row = this.get(requestId);
    if (row) this.write({ ...row, stopped: true });
  }

  private write(value: ImageReception): void {
    const row = imageReceptionSchema.parse(value);
    if (JSON.stringify(this.history.receptions.get(row.requestId)) === JSON.stringify(row)) return;
    this.manager.appendCustomEntry(IMAGE_REQUEST_RECEPTION, row);
    this.history.refresh();
  }
}

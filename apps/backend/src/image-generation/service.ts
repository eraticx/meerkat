import type { ImageContent } from "@earendil-works/pi-ai";
import type { ImageRequest, ImageAcceptance } from "@meerkat/protocol";
import type { AttachmentService } from "../attachment/service.js";
import type { SessionRegistry } from "../session/registry.js";
import type { SessionHost } from "../session/host/host.js";
import type { SessionModelRuntime } from "../session/host/model-runtime.js";
import { SessionBusyError, SessionNotFoundError } from "../session/errors.js";
import { ApiServiceError } from "../server/errors.js";
import { imageFingerprint } from "./session.js";
import { MAX_IMAGE_INPUT_BYTES } from "./models.js";
import { assertImageHistoryExecution } from "./history.js";
import type { SessionRepository } from "../session/repository.js";
import { SqliteImageRequestProjection } from "./sqlite-request-projection.js";

/** 重试和替换必须保留已冻结的模型、操作与来源；不一致时拒绝请求。 */
function assertHistoryOperation(original: ImageRequest, request: ImageRequest): void {
  if (
    original.operation !== request.operation ||
    original.providerId !== request.providerId ||
    original.modelId !== request.modelId ||
    original.sourceAttachmentId !== request.sourceAttachmentId ||
    original.operationConstraint !== request.operationConstraint ||
    original.stylePreset !== request.stylePreset ||
    original.quality !== request.quality ||
    original.resolution !== request.resolution ||
    (!request.retryItemIndices && original.count !== request.count) ||
    (original.aspectRatio !== request.aspectRatio &&
      !(request.retryItemIndices && request.aspectRatio === undefined))
  )
    throw new ApiServiceError("INVALID_REQUEST", "历史操作或来源不能改变，请新建请求。");
}

/** Validates image submissions and shares reception promises before Host busy checks. */
export class ImageRequestService {
  private readonly imageSubmissions = new Map<
    string,
    { fingerprint: string; promise: Promise<ImageAcceptance> }
  >();
  public constructor(
    private readonly registry: SessionRegistry,
    private readonly models: SessionModelRuntime,
    private readonly attachments: AttachmentService,
    private readonly accepted: (host: SessionHost, message: string) => void,
    private readonly repository: SessionRepository,
  ) {}
  /** Public builtin image capabilities without credentials or unverified provider parameters. */
  public imageModels() {
    return this.models.images.list();
  }

  /** 定点读取指定会话的图片请求；不存在时报告 IMAGE_REQUEST_NOT_FOUND，不启动执行。 */
  public async imageRequest(sessionId: string, requestId: string) {
    return this.repository.runtime.readView(() => {
      const metadata = this.repository.getSession(sessionId);
      if (!metadata) throw new SessionNotFoundError();
      const host = this.registry.peek(sessionId);
      const state =
        host && !host.isInvalid
          ? host.imageRequests.get(requestId, host.isBusy, true, true)
          : new SqliteImageRequestProjection(
              this.repository.runtime,
              sessionId,
              this.repository.runtime.latestEntryId(sessionId),
              this.attachments,
            ).get(requestId);
      if (!state) throw new ApiServiceError("IMAGE_REQUEST_NOT_FOUND", "图片请求不存在。");
      return state;
    });
  }

  /** Deduplicates before busy/config/source checks; only persisted intent/user pairs receive 202. */
  public async promptImages(
    sessionId: string,
    message: string,
    request: ImageRequest,
    attachmentIds: readonly string[] = [],
  ): Promise<ImageAcceptance> {
    const fingerprint = imageFingerprint({ message, imageRequest: request, attachmentIds });
    const key = `${sessionId}:${request.requestId}`;
    const pending = this.imageSubmissions.get(key);
    if (pending) {
      if (pending.fingerprint !== fingerprint)
        throw new ApiServiceError("IMAGE_REQUEST_CONFLICT", "同一请求 ID 的内容不能改变。");
      return this.waitImageAcceptance(pending.promise);
    }
    const promise = this.acceptImageRequest(
      sessionId,
      message,
      request,
      attachmentIds,
      fingerprint,
    );
    this.imageSubmissions.set(key, { fingerprint, promise });
    void promise.finally(() => this.imageSubmissions.delete(key)).catch(() => undefined);
    return this.waitImageAcceptance(promise);
  }

  private async waitImageAcceptance(promise: Promise<ImageAcceptance>): Promise<ImageAcceptance> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () =>
              reject(
                new ApiServiceError(
                  "IMAGE_REQUEST_RECEIVING",
                  "图片请求仍在接收，请按原请求 ID 查询。",
                ),
              ),
            30_000,
          );
          timeout.unref();
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async acceptImageRequest(
    sessionId: string,
    message: string,
    request: ImageRequest,
    attachmentIds: readonly string[],
    fingerprint: string,
  ): Promise<ImageAcceptance> {
    return this.registry.withHost(sessionId, (host) =>
      this.acceptWithHost(host, message, request, attachmentIds, fingerprint),
    );
  }

  /** Keeps the same Host alive while source files are validated before the input can be accepted. */
  private async acceptWithHost(
    host: SessionHost,
    message: string,
    request: ImageRequest,
    attachmentIds: readonly string[],
    fingerprint: string,
  ): Promise<ImageAcceptance> {
    const sessionId = host.sessionId;
    const previous = host.imageRequests.reception(request.requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        throw new ApiServiceError("IMAGE_REQUEST_CONFLICT", "同一请求 ID 的内容不能改变。");
      if (previous.acceptance === "accepted" && previous.userEntryId && previous.intentEntryId) {
        const run = host.runs.getHandle(previous.userEntryId);
        if (!run)
          throw new ApiServiceError("IMAGE_REQUEST_INCONSISTENT", "图片接收缺少已提交的 Run。");
        return {
          requestId: previous.requestId,
          userEntryId: previous.userEntryId,
          intentEntryId: previous.intentEntryId,
          run,
        };
      }
      if (previous.acceptance === "inconsistent")
        throw new ApiServiceError(
          "IMAGE_REQUEST_INCONSISTENT",
          "图片请求的持久化关联不一致，请检查会话恢复状态。",
        );
      if (previous.acceptance === "receiving")
        throw new ApiServiceError(
          "IMAGE_REQUEST_RECEIVING",
          "图片请求仍在接收，请按原请求 ID 查询。",
        );
    }
    const inherited = host.imageRequests.get(request.requestId, host.isBusy, false);
    if (inherited && inherited.originSessionId !== sessionId)
      throw new ApiServiceError(
        "IMAGE_REQUEST_CONFLICT",
        "分叉会话中的新创作必须使用新的请求 ID。",
      );
    if (host.isBusy) throw new SessionBusyError();
    if (
      attachmentIds.length &&
      (request.operation === "text-to-image" ||
        attachmentIds.length !== 1 ||
        attachmentIds[0] !== request.sourceAttachmentId)
    )
      throw new ApiServiceError("INVALID_REQUEST", "图片编辑只能提交选中的一张来源图片。");

    const resolved = this.models.images.resolve(request);
    if (host.describe().mode === "plan")
      throw new ApiServiceError("INVALID_REQUEST", "图片创作需要普通工作模式。");
    if (request.originalRequestId) {
      const original = host.imageRequests.get(request.originalRequestId, host.isBusy, false);
      if (!original?.result || !original.onCurrentBranch)
        throw new ApiServiceError("INVALID_REQUEST", "原请求不在当前分支或尚无生成结果。");
      assertHistoryOperation(original.result.request, request);
      assertImageHistoryExecution(original.result, request, resolved.executionSnapshot);
      if (
        request.retryItemIndices &&
        (request.count !== request.retryItemIndices.length ||
          request.retryItemIndices.some((index) => {
            const item = original.result?.items.find((item) => item.itemIndex === index);
            return item?.state !== "failed" || item.images.length > 0;
          }))
      )
        throw new ApiServiceError(
          "INVALID_REQUEST",
          "只允许重试明确失败的项，未知项需要单独处理。",
        );
    }
    let images: ImageContent[] = [];
    if (request.sourceAttachmentId) {
      const visible = host.imageRequests.hasVisibleAttachment(request.sourceAttachmentId);
      const uploaded = attachmentIds.includes(request.sourceAttachmentId);
      if (!visible && !uploaded)
        throw new ApiServiceError("ATTACHMENT_NOT_FOUND", "来源图片不在当前分支。");
      const source = uploaded
        ? await this.attachments.loadInputAttachment(request.sourceAttachmentId, sessionId)
        : await this.attachments.loadAttachment(request.sourceAttachmentId, undefined, sessionId);
      if (source.size > MAX_IMAGE_INPUT_BYTES)
        throw new ApiServiceError("INVALID_REQUEST", "图片超过当前编辑输入上限。");
      images = [
        { type: "image", data: source.data.toString("base64"), mimeType: source.mediaType },
      ];
    }
    if (request.replacesUserEntryId) {
      const original = host.imageRequests.forUser(request.replacesUserEntryId);
      if (
        !original?.request ||
        !original.onCurrentBranch ||
        original.requestId === request.requestId
      )
        throw new ApiServiceError(
          "INVALID_REQUEST",
          "修改图片请求必须使用新 ID 并关联当前用户消息。",
        );
      if (original.result)
        assertImageHistoryExecution(original.result, request, resolved.executionSnapshot);
      assertHistoryOperation(original.result?.request ?? original.request, request);
    }
    // Recheck after asynchronous file reads, before the reservation and exclusive prompt start.
    if (host.isBusy) throw new SessionBusyError();
    if (host.describe().mode === "plan")
      throw new ApiServiceError("INVALID_REQUEST", "图片创作需要普通工作模式。");
    if (
      request.sourceAttachmentId &&
      !attachmentIds.includes(request.sourceAttachmentId) &&
      !host.imageRequests.hasVisibleAttachment(request.sourceAttachmentId)
    )
      throw new ApiServiceError("ATTACHMENT_NOT_FOUND", "来源图片不在当前分支。");
    this.attachments.adoptUploads(sessionId, attachmentIds);
    const row = host.imageRequests.reserve(request.requestId, fingerprint);
    const receipt = await host.promptImage({ row, request, text: message, images });
    this.accepted(host, message);
    return receipt;
  }
}

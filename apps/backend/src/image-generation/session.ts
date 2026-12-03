import { createHash } from "node:crypto";
import type {
  InlineExtension,
  SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { Message } from "@earendil-works/pi-ai";
import {
  IMAGE_REQUEST_INTENT,
  IMAGE_REQUEST_END,
  IMAGE_REQUEST_ABANDONED,
  IMAGE_GENERATION_TOOL,
  imageIntentSchema,
  imageReceptionSchema,
  type ImageRequest,
  type ImageAcceptance,
  type ImageRequestState,
  type ImageModelCapability,
} from "@meerkat/protocol";
import type { ImageGenerationRepository } from "./repository.js";
import { ImageRequestReceptions, type ImageReception } from "./receptions.js";
import { ApiServiceError } from "../server/errors.js";
import type { AttachmentService } from "../attachment/service.js";
import { ImageRequestHistory } from "./request-history.js";
import { ImageRequestProjection } from "./request-projection.js";
import { SqliteImageRequestProjection } from "./sqlite-request-projection.js";
import { SqliteImageRequestQueries } from "./sqlite-request-queries.js";
import { NativeSessionQueries } from "../session/history/native-queries.js";
import { batchSessionAppends } from "../session/history/append-observer.js";
import { sessionEntry } from "../session/history/session-history.js";

/** Canonical JSON hashing is independent of caller property order. */
export function imageFingerprint(value: unknown): string {
  const canonical = (input: unknown): unknown =>
    Array.isArray(input)
      ? input.map(canonical)
      : input && typeof input === "object"
        ? Object.fromEntries(
            Object.entries(input)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, item]) => [key, canonical(item)]),
          )
        : input;
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}

interface PendingImageRequest {
  row: ImageReception;
  request: ImageRequest;
  accept: (value: Omit<ImageAcceptance, "run">) => void;
  receipt?: Omit<ImageAcceptance, "run">;
}

/** Couples one reception to the exact public append boundary; no lifecycle leaks into shared packages. */
export class SessionImageRequests {
  private pending: PendingImageRequest | null = null;
  private readonly history: ImageRequestHistory;
  private readonly projection: ImageRequestProjection;
  private readonly receptions: ImageRequestReceptions;
  public constructor(
    private readonly manager: SessionManager,
    private readonly repository: ImageGenerationRepository,
    private readonly files: AttachmentService,
  ) {
    this.history = new ImageRequestHistory(manager);
    this.receptions = new ImageRequestReceptions(manager, this.history);
    this.projection = new ImageRequestProjection(
      manager,
      this.history,
      this.receptions,
      repository,
      () => this.active?.requestId,
      files,
    );
  }

  /** Drops all per-turn associations after an exclusive runtime projection replacement. */
  public reset(): void {
    this.history.reset();
  }

  /** 在 Entry 成功追加后增量更新关联；不修改持久化接收和去重记录。 */
  public appended(entry: SessionEntry): void {
    this.history.appended(entry);
  }

  /** Publishes acceptance only after the enclosing intent/User/reception batch has committed. */
  public committed(entry: SessionEntry): void {
    const pending = this.pending;
    if (entry.id === pending?.receipt?.userEntryId) pending.accept(pending.receipt);
  }

  /** 按 ID 定点读取任意历史请求；内部控制检查可以跳过附件文件探测。 */
  public get(
    requestId: string,
    running = false,
    checkFiles = true,
    deferResults = false,
  ): ImageRequestState | null {
    return this.receptions.get(requestId) === null
      ? new SqliteImageRequestProjection(
          this.repository.runtime,
          this.manager.getSessionId(),
          this.manager.getLeafId(),
          this.files,
        ).get(requestId)
      : this.projection.get(requestId, running, checkFiles, deferResults);
  }

  /** 定点读取本会话接收事实；分叉继承的请求不会取得本会话执行权限。 */
  public reception(requestId: string): ImageReception | null {
    const local = this.receptions.get(requestId);
    if (local) return local;
    const entries = new SqliteImageRequestQueries(
      this.repository.runtime,
      this.manager.getSessionId(),
    ).receptions(requestId);
    for (const entry of entries.reverse()) {
      const row = imageReceptionSchema.parse(entry.data);
      if (row.sessionId === this.manager.getSessionId()) return row;
    }
    return null;
  }

  /** 为新请求登记接收尝试；已接受身份不能重置，文件已归属当前会话。 */
  public reserve(requestId: string, fingerprint: string): ImageReception {
    const previous = this.reception(requestId);
    if (
      previous &&
      (previous.acceptance !== "not_accepted" || previous.fingerprint !== fingerprint)
    )
      throw new Error("Image request cannot be reserved again.");
    return this.receptions.reserve(requestId, fingerprint);
  }

  /** 生成调用前持久化唯一消费记录，已消费或停止的请求不能再次执行。 */
  public consume(requestId: string, toolCallId: string, invocationId: string): void {
    this.receptions.consume(requestId, toolCallId, invocationId);
  }

  /** 按图片用户消息定位历史请求；未关联图片请求时返回 null。 */
  public forUser(userEntryId: string): ImageRequestState | null {
    this.history.refresh();
    const requestId = this.history.requestId(userEntryId);
    const state = requestId ? this.get(requestId, false, false) : null;
    return state?.userEntryId === userEntryId ? state : null;
  }

  /** Current branch membership for attachment/source validation, without scanning message contents. */
  public containsEntry(entryId: string): boolean {
    const leaf = this.manager.getLeafId();
    return (
      leaf !== null &&
      new NativeSessionQueries(this.repository.runtime).isAncestor(
        this.manager.getSessionId(),
        leaf,
        entryId,
      )
    );
  }

  /** 编辑来源必须出现在当前消息分支；复用内存索引，不维护文件引用或回收关系。 */
  public hasVisibleAttachment(id: string): boolean {
    const rows = this.repository.runtime.sql.statement(
      `SELECT body.entry_id FROM run_event body, json_each(body.data_json, '$.data.attachments') ref
       WHERE body.session_id = ? AND body.type = 'custom.attachment'
         AND json_extract(ref.value, '$.id') = ?`,
    );
    for (const value of rows.iterate(this.manager.getSessionId(), id)) {
      const entryId = (value as { entry_id: string }).entry_id;
      if (this.containsEntry(entryId)) return true;
    }
    return false;
  }

  /** Nearest User is returned only when it belongs to an indexed image request. */
  public get currentUserEntryId(): string | null {
    this.history.refresh();
    return this.history.currentUserId();
  }

  /** 绑定一次接收与接受回调；已有接收进行中时抛错，回调仅在输入提交后调用。 */
  public prepare(
    row: ImageReception,
    request: ImageRequest,
    accept: PendingImageRequest["accept"],
  ): void {
    if (this.pending) throw new Error("An image request is already receiving.");
    this.pending = { row, request, accept };
  }

  public get active(): ImageRequest | null {
    return this.pending?.request ?? null;
  }

  /** Records explicit stop before the Host signals Pi, preserving uncertainty of in-flight calls. */
  public stopActive(): void {
    if (this.pending) this.receptions.stop(this.pending.row.requestId);
  }

  /** Runs inside attachment capture, after its manifest and before the original Pi append. */
  public appendUser(message: Message, append: () => string): string {
    const pending = this.pending;
    if (
      !pending ||
      message.role !== "user" ||
      this.receptions.get(pending.row.requestId)?.acceptance === "accepted"
    )
      return append();
    const intentEntryId = this.manager.appendCustomEntry(IMAGE_REQUEST_INTENT, {
      version: 1,
      originSessionId: pending.row.sessionId,
      attemptId: pending.row.attemptId,
      fingerprint: pending.row.fingerprint,
      userFingerprint: imageFingerprint(message.content),
      request: pending.request,
    });
    const userEntryId = append();
    const user = sessionEntry(this.manager, userEntryId);
    if (user?.parentId !== intentEntryId) throw new Error("Image reception append chain changed.");
    this.receptions.accept(pending.row, intentEntryId, userEntryId);
    pending.receipt = { requestId: pending.row.requestId, intentEntryId, userEntryId };
    return userEntryId;
  }

  /** 启动时核对全部请求；接收失败时仅核对指定请求，始终保留直接子和指纹校验。 */
  public reconcile(requestId?: string): void {
    this.history.refresh();
    const seen = new Set<string>();
    const records = requestId
      ? [this.history.requests.get(requestId)]
      : [...this.history.requests.values()];
    const intents = records.flatMap((record) =>
      (record?.intents ?? []).flatMap((entry) => {
        const intent = imageIntentSchema.parse(entry.data);
        return intent.originSessionId === this.manager.getSessionId() &&
          !this.history.abandoned.has(entry.id)
          ? [{ entry, intent }]
          : [];
      }),
    );
    const counts = new Map<string, number>();
    for (const { intent } of intents)
      counts.set(intent.request.requestId, (counts.get(intent.request.requestId) ?? 0) + 1);
    for (const { entry, intent } of intents) {
      const children = this.history.children(entry.id);
      const user = children[0];
      const existing = this.receptions.get(intent.request.requestId);
      if (existing?.acceptance === "inconsistent") continue;
      if (!existing) this.receptions.reserve(intent.request.requestId, intent.fingerprint);
      if (
        counts.get(intent.request.requestId) !== 1 ||
        (existing &&
          (existing.fingerprint !== intent.fingerprint || existing.attemptId !== intent.attemptId))
      ) {
        this.receptions.setAcceptance(intent.request.requestId, "inconsistent");
        continue;
      }
      if (!children.length) {
        if (existing?.acceptance === "accepted") {
          this.receptions.setAcceptance(intent.request.requestId, "inconsistent");
          continue;
        }
        this.receptions.setAcceptance(intent.request.requestId, "not_accepted");
        this.manager.appendCustomEntry(IMAGE_REQUEST_ABANDONED, {
          requestId: intent.request.requestId,
          intentEntryId: entry.id,
        });
        continue;
      }
      if (
        children.length !== 1 ||
        user?.type !== "message" ||
        user.message.role !== "user" ||
        imageFingerprint(user.message.content) !== intent.userFingerprint ||
        (existing &&
          (existing.fingerprint !== intent.fingerprint ||
            (existing.acceptance === "accepted" && existing.userEntryId !== user.id)))
      ) {
        this.receptions.setAcceptance(intent.request.requestId, "inconsistent");
        continue;
      }
      this.receptions.accept(
        {
          sessionId: intent.originSessionId,
          requestId: intent.request.requestId,
          fingerprint: intent.fingerprint,
          attemptId: intent.attemptId,
        },
        entry.id,
        user.id,
      );
      seen.add(intent.request.requestId);
    }
    const rows = requestId
      ? [this.receptions.get(requestId)].filter((row) => row !== null)
      : this.receptions.list();
    for (const row of rows) {
      if (row.acceptance === "receiving" && !seen.has(row.requestId))
        this.receptions.setAcceptance(row.requestId, "not_accepted");
      if (row.acceptance === "accepted" && !seen.has(row.requestId))
        this.receptions.setAcceptance(row.requestId, "inconsistent");
    }
  }

  /** 在当前尾部同事务补记接收及无工具结果；目标由记录 ID 关联，不回放执行。 */
  public recoverRequest(requestId: string): void {
    batchSessionAppends(this.manager, () => {
      this.reconcile(requestId);
      this.settle(true, false, requestId);
    });
  }

  /** Persists no-tool completion after tool recovery; startup may restrict work to one proven request. */
  public settle(restarted = false, stopped = false, requestId?: string): void {
    this.history.refresh();
    for (const id of requestId ? [requestId] : this.history.unsettled) {
      const state = this.get(id, false, false);
      if (
        !state ||
        state.originSessionId !== this.manager.getSessionId() ||
        state.acceptance !== "accepted" ||
        !state.userEntryId ||
        state.toolResultEntryId
      ) {
        this.history.unsettled.delete(id);
        continue;
      }
      if (this.history.end(state.userEntryId)) {
        this.history.unsettled.delete(id);
        continue;
      }
      const descendants = this.history.descendants(state.userEntryId);
      const toolNotExecuted = descendants.some(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "toolResult" &&
          entry.message.toolName === IMAGE_GENERATION_TOOL,
      );
      const failed = descendants.some(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "assistant" &&
          entry.message.stopReason === "error",
      );
      this.manager.appendCustomEntry(IMAGE_REQUEST_END, {
        version: 1,
        originSessionId: state.originSessionId,
        requestId: state.requestId,
        userEntryId: state.userEntryId,
        reasonCode:
          stopped || this.receptions.get(state.requestId)?.stopped
            ? "STOPPED"
            : toolNotExecuted
              ? "TOOL_NOT_EXECUTED"
              : restarted
                ? "BACKEND_RESTARTED"
                : failed
                  ? "MODEL_FAILED_BEFORE_TOOL"
                  : "NO_TOOL_CALL",
      });
      this.history.unsettled.delete(id);
    }
    const pending = this.pending;
    if (pending && this.receptions.get(pending.row.requestId)?.acceptance === "receiving")
      this.receptions.setAcceptance(pending.row.requestId, "not_accepted");
    this.pending = null;
  }

  /** Projects only the requested history window or recent branch tail, preserving the active request. */
  public project(
    entries?: readonly { id: string }[],
    leafId = this.manager.getLeafId(),
    running = false,
    checkFiles = true,
  ): ImageRequestState[] {
    if (!entries) return this.projection.project(entries, leafId, running, checkFiles);
    return new SqliteImageRequestProjection(
      this.repository.runtime,
      this.manager.getSessionId(),
      leafId,
      this.files,
    ).project(entries);
  }

  /** Rejects consumed, terminal and fork-inherited requests before any paid image call. */
  public executable(): ImageRequest {
    const request = this.active;
    const state = request ? this.get(request.requestId, false, false) : null;
    const row = request ? this.receptions.get(request.requestId) : null;
    if (
      !request ||
      !state ||
      state.acceptance !== "accepted" ||
      state.result ||
      !["accepted", "running"].includes(state.phase) ||
      row?.toolCallId ||
      row?.stopped ||
      this.history.currentUserId() !== row?.userEntryId
    )
      throw new ApiServiceError(
        "INVALID_REQUEST",
        "图片请求已结束或没有已接受的创作请求；补做图片请新建请求。",
      );
    return request;
  }
}

/** 提供本轮设置及可用图片模型；图片数量固定为用户提交值，其余执行参数由模型决定。 */
export function createImageRequestExtension(
  requests: SessionImageRequests,
  availableModels: () => readonly ImageModelCapability[],
): InlineExtension {
  return {
    name: "meerkat-image-request",
    hidden: true,
    factory: (pi) => {
      pi.on("context_with_system", (event) => {
        const request = requests.active;
        const instructions = request
          ? [
              "用户正在图片创作模式中对话。先理解当前消息和上下文，给出适当的分析说明，再自主判断是否调用 generate_images；不要仅因处于图片模式就生成图片。",
              "图片创作入口表达了创作意图：结合用户描述设计画面；如果只是解释、分析或需要澄清，可以仅回复文字。需要图片时由你决定实际画面描述、可用图片模型、操作、比例及风格，并遵守用户明确要求。",
              `本轮固定为 ${request.count} 次串行生成请求；每次实际图片数以供应商返回及保存结果为准。`,
              "需要生图时，先用简洁的可见正文说明画面构思及生成方案，不披露内部思考，也不声称已经生成或正在生成；真实工具开始后才报告生成中，完成、失败及数量以工具结果为准。",
              `本轮设置（不是已执行的生图请求，数量固定，其余未指定的工具参数采用此默认值）：${JSON.stringify(request)}。`,
              "图片操作须匹配模型 imageCapabilities：text-to-image 是无来源的文生图；image-to-image 是携带参考图的转换；image-edit 是携带原图的明确修改。实际接口由服务商适配：OpenAI 编辑使用 Edits，Agnes 的生成、图生图和编辑均使用 Generations。存在来源时不能丢弃来源。用户明确要求编辑或设置 operationConstraint 时必须保留编辑意图，不得静默降级或换用不支持该操作的模型。",
              `当前可用图片模型及能力：${JSON.stringify(availableModels())}。只能使用这些模型；编辑只能使用本轮已选来源。`,
              request.originalRequestId || request.replacesUserEntryId
                ? "本轮属于历史重新生成、失败项重试或消息替换；实际调用须保留原图片模型、数量、分辨率、比例、风格和来源。"
                : "可在工具参数中覆盖未被用户明确约束的默认设置；aspectRatio、resolution 传 null 可取消默认值，风格直接组织进 prompt，档位与比例必须在模型能力范围内。",
              "工具每个提交最多执行一次；根据真实结果说明成功、失败和未知项，未知结果不得自动重试或补图。",
            ].join("\n")
          : `图片生成工具可独立使用。仅在用户需要新图片时调用 generate_images，明确描述、操作、数量及来源；解释图片或回复续写不应自动产生新的付费请求。可用模型：${JSON.stringify(availableModels())}。`;
        return {
          messages: [
            ...event.messages,
            {
              role: "system" as const,
              content: "",
              sections: { meerkat_image_request: instructions },
              timestamp: 0,
            },
          ],
        };
      });
    },
  };
}

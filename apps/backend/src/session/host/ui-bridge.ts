import { randomUUID } from "node:crypto";

import type {
  ExtensionUIDialogOptions,
  ExtensionUIContext,
  RpcExtensionUIRequest,
  RpcExtensionUIResponse,
} from "@earendil-works/pi-coding-agent";

import {
  sessionQuestionnaireResponseSchema,
  type SessionQuestionnaireRequest,
  type SessionQuestionnaireResult,
  type SessionUiRequest,
  type SessionUiResponse,
  type ToolApproval,
  type SessionToolApprovalRequest,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";

type DialogRequest = Extract<
  RpcExtensionUIRequest,
  { method: "select" | "confirm" | "input" | "editor" }
>;
type WithoutWireFields<T> = T extends unknown ? Omit<T, "type" | "id"> : never;
type DialogRequestBody = WithoutWireFields<DialogRequest>;
type UiRequestBody = WithoutWireFields<RpcExtensionUIRequest>;

interface PendingDialog {
  request: DialogRequest | SessionQuestionnaireRequest | SessionToolApprovalRequest;
  activate: () => void;
  resolve: (response: SessionUiResponse) => void;
  cancel: () => void;
}

/** Queues Session interactions; only the waiting Promise is ephemeral, with facts saved by call hooks. */
export class SessionUiBridge {
  private pending: PendingDialog | null = null;
  private readonly queued: PendingDialog[] = [];

  public constructor(
    private readonly emit: (request: SessionUiRequest) => void,
    private readonly onPendingRequestChange: () => void,
  ) {}

  /** Queued dialogs also retain their live operation and cannot survive a Host unload. */
  public get hasPendingRequests(): boolean {
    return this.pending !== null || this.queued.length > 0;
  }

  /** @returns A defensive copy of the current response-requiring request. */
  public getPendingRequest(): PendingDialog["request"] | null {
    return this.pending ? structuredClone(this.pending.request) : null;
  }

  /** Uses the durable approval ID and saves the decision before acknowledging a UI response. */
  public confirmApproval(
    approval: ToolApproval,
    message: string,
    options: ExtensionUIDialogOptions | undefined,
    decide: (approved: boolean, cancelled: boolean) => boolean,
  ): Promise<boolean> {
    return this.waitForResponse(
      {
        type: "session_tool_approval_request",
        id: approval.id,
        toolInvocationId: approval.toolInvocationId,
        method: "confirm",
        title: approval.summary,
        message,
      },
      options,
      false,
      (response) => decide("confirmed" in response && response.confirmed, "cancelled" in response),
      () => decide(false, true),
    );
  }

  /** Routes a durable decision to its exact live approval, including queued parallel tool waits. */
  public decideApproval(id: string, approved: boolean): boolean {
    const dialog = this.approvalDialog(id);
    if (!dialog) return false;
    dialog.resolve({ confirmed: approved });
    return true;
  }

  /** Removes revoked waits as a batch before activating the next still-valid interaction. */
  public cancelApprovals(ids: readonly string[]): void {
    const selected = new Set(ids);
    const matches = (dialog: PendingDialog) =>
      dialog.request.type === "session_tool_approval_request" && selected.has(dialog.request.id);
    const pending = this.pending && matches(this.pending) ? this.pending : null;
    const dialogs = [...(pending ? [pending] : []), ...this.queued.filter(matches)];
    if (pending) this.pending = null;
    for (let index = this.queued.length - 1; index >= 0; index -= 1) {
      const dialog = this.queued[index];
      if (dialog && matches(dialog)) this.queued.splice(index, 1);
    }
    for (const dialog of dialogs) dialog.cancel();
    if (pending) {
      this.activateNext();
      if (!this.pending) this.onPendingRequestChange();
    }
  }

  private approvalDialog(id: string): PendingDialog | undefined {
    if (
      this.pending?.request.type === "session_tool_approval_request" &&
      this.pending.request.id === id
    )
      return this.pending;
    return this.queued.find(
      (dialog) =>
        dialog.request.type === "session_tool_approval_request" && dialog.request.id === id,
    );
  }

  /** 仅完成匹配当前 ID 且回答类型有效的请求；非法回答保留等待并抛出参数错误。 */
  public respond(id: string, response: SessionUiResponse): boolean {
    const pending = this.pending;
    if (
      !pending ||
      pending.request.id !== id ||
      pending.request.type === "session_tool_approval_request"
    )
      return false;
    const method = pending.request.method;
    if (
      !("cancelled" in response) &&
      (method === "questionnaire"
        ? !("kind" in response)
        : method === "confirm"
          ? !("confirmed" in response)
          : !("value" in response))
    )
      throw new ApiServiceError("INVALID_REQUEST", "回答类型与当前交互请求不匹配。");
    if (
      method === "select" &&
      "value" in response &&
      !pending.request.options.includes(response.value)
    )
      throw new ApiServiceError("INVALID_REQUEST", "请选择当前问题提供的选项。");
    pending.resolve(response);
    return true;
  }

  /**
   * 等待整轮问答；用户取消或 signal 中止时返回取消状态，不提交草稿。
   * @param request - 后端已分配标识的问题集合。
   * @param signal - 工具停止信号；无默认超时。
   * @returns 经当前问题集合校验的完整回答，非法回答不会结束等待。
   */
  public askQuestions(
    request: SessionQuestionnaireRequest,
    signal?: AbortSignal,
    beforeFinish?: (cancelled: boolean) => void,
  ): Promise<SessionQuestionnaireResult> {
    const cancelled: SessionQuestionnaireResult = {
      status: "cancelled",
      questions: request.questions,
      answers: [],
    };
    return this.waitForResponse(
      request,
      signal ? { signal } : undefined,
      cancelled,
      (response) => {
        if ("cancelled" in response) {
          beforeFinish?.(true);
          return cancelled;
        }
        const { answers } = sessionQuestionnaireResponseSchema.parse(response);
        if (answers.length !== request.questions.length)
          throw new ApiServiceError("INVALID_REQUEST", "请回答或跳过全部问题。");
        for (const question of request.questions) {
          const answer = answers.find(({ questionId }) => questionId === question.id);
          if (!answer) throw new ApiServiceError("INVALID_REQUEST", "回答包含未知问题或缺少问题。");
          if (
            answer.status === "answered" &&
            "optionId" in answer &&
            (question.kind !== "single_select" ||
              !question.options.some(({ id }) => id === answer.optionId))
          )
            throw new ApiServiceError("INVALID_REQUEST", "回答选项不属于当前问题。");
        }
        beforeFinish?.(false);
        return { status: "completed", questions: request.questions, answers };
      },
      () => {
        beforeFinish?.(true);
        return cancelled;
      },
    );
  }

  /** Cancels all in-memory dialogs during abort, replacement or disposal. */
  public cancelPending(): void {
    const dialogs = [...(this.pending ? [this.pending] : []), ...this.queued];
    if (dialogs.length === 0) return;
    this.pending = null;
    this.queued.length = 0;
    for (const dialog of dialogs) dialog.cancel();
    this.onPendingRequestChange();
  }

  /** @returns Pi's UI interface backed by Session SSE and response routes. */
  public createContext(): ExtensionUIContext {
    return {
      select: (title, options, opts) =>
        this.openDialog(
          { method: "select", title, options, ...(opts?.timeout ? { timeout: opts.timeout } : {}) },
          opts,
          undefined,
          (response) => ("value" in response ? response.value : undefined),
        ),
      confirm: (title, message, opts) =>
        this.openDialog(
          {
            method: "confirm",
            title,
            message,
            ...(opts?.timeout ? { timeout: opts.timeout } : {}),
          },
          opts,
          false,
          (response) => ("confirmed" in response ? response.confirmed : false),
        ),
      input: (title, placeholder, opts) =>
        this.openDialog(
          {
            method: "input",
            title,
            ...(placeholder ? { placeholder } : {}),
            ...(opts?.timeout ? { timeout: opts.timeout } : {}),
          },
          opts,
          undefined,
          (response) => ("value" in response ? response.value : undefined),
        ),
      editor: (title, prefill) =>
        this.openDialog(
          { method: "editor", title, ...(prefill ? { prefill } : {}) },
          undefined,
          undefined,
          (response) => ("value" in response ? response.value : undefined),
        ),
      notify: (message, notifyType) =>
        this.emitOneWay({
          method: "notify",
          message,
          ...(notifyType ? { notifyType } : {}),
        }),
      setStatus: (statusKey, statusText) =>
        this.emitOneWay({ method: "setStatus", statusKey, statusText }),
      setWidget: (widgetKey, content, options) => {
        if (content === undefined || Array.isArray(content)) {
          this.emitOneWay({
            method: "setWidget",
            widgetKey,
            widgetLines: content,
            ...(options?.placement ? { widgetPlacement: options.placement } : {}),
          });
        }
      },
      setTitle: (title) => this.emitOneWay({ method: "setTitle", title }),
      setEditorText: (text) => this.emitOneWay({ method: "set_editor_text", text }),
      pasteToEditor: (text) => this.emitOneWay({ method: "set_editor_text", text }),
      getEditorText: () => "",
      onTerminalInput: () => () => undefined,
      setWorkingMessage: () => undefined,
      setWorkingVisible: () => undefined,
      setWorkingIndicator: () => undefined,
      setHiddenThinkingLabel: () => undefined,
      setFooter: () => undefined,
      setHeader: () => undefined,
      custom: async () => {
        throw new Error("Custom terminal UI is unavailable in Backend mode.");
      },
      addAutocompleteProvider: () => undefined,
      setEditorComponent: () => undefined,
      getEditorComponent: () => undefined,
      theme: {} as ExtensionUIContext["theme"],
      getAllThemes: () => [],
      getTheme: () => undefined,
      setTheme: () => ({ success: false, error: "Theme switching is unavailable." }),
      getToolsExpanded: () => false,
      setToolsExpanded: () => undefined,
    };
  }

  private openDialog<T>(
    request: DialogRequestBody,
    options: ExtensionUIDialogOptions | undefined,
    defaultValue: T,
    parse: (response: RpcExtensionUIResponse) => T,
  ): Promise<T> {
    const fullRequest = {
      type: "extension_ui_request",
      id: randomUUID(),
      ...request,
    } as DialogRequest;
    return this.waitForResponse(fullRequest, options, defaultValue, (response) =>
      parse({
        type: "extension_ui_response",
        id: fullRequest.id,
        ...response,
      } as RpcExtensionUIResponse),
    );
  }

  private waitForResponse<T>(
    fullRequest: PendingDialog["request"],
    options: ExtensionUIDialogOptions | undefined,
    defaultValue: T,
    parse: (response: SessionUiResponse) => T,
    onCancel?: () => T,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      let active = false;
      const cleanup = () => {
        if (timeout) clearTimeout(timeout);
        options?.signal?.removeEventListener("abort", cancel);
        if (this.pending?.request.id === fullRequest.id) this.pending = null;
        else {
          const index = this.queued.findIndex(({ request }) => request.id === fullRequest.id);
          if (index >= 0) this.queued.splice(index, 1);
        }
      };
      const complete = (value: T) => {
        if (settled) return;
        settled = true;
        const wasPending = active && this.pending?.request.id === fullRequest.id;
        cleanup();
        resolve(value);
        if (wasPending) {
          this.activateNext();
          if (!this.pending) this.onPendingRequestChange();
        }
      };
      const cancel = () => {
        if (settled) return;
        try {
          complete(onCancel ? onCancel() : defaultValue);
        } catch (error) {
          settled = true;
          cleanup();
          reject(error);
          this.activateNext();
        }
      };
      const dialog: PendingDialog = {
        request: fullRequest,
        activate: () => {
          if (settled) return;
          active = true;
          this.pending = dialog;
          if (options?.timeout) timeout = setTimeout(cancel, options.timeout);
          this.emit(fullRequest);
          this.onPendingRequestChange();
        },
        cancel,
        resolve: (response) => {
          if (!settled) complete(parse(response));
        },
      };
      options?.signal?.addEventListener("abort", cancel, { once: true });
      if (options?.signal?.aborted) {
        cancel();
      } else if (this.pending) {
        this.queued.push(dialog);
      } else {
        dialog.activate();
      }
    });
  }

  private activateNext(): void {
    if (this.pending) return;
    this.queued.shift()?.activate();
  }

  private emitOneWay(request: UiRequestBody): void {
    this.emit({
      type: "extension_ui_request",
      id: randomUUID(),
      ...request,
    } as RpcExtensionUIRequest);
  }
}

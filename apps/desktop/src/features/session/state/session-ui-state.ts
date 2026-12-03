import type {
  PiExtensionUiRequest,
  SessionQuestionAnswer,
  SessionUiRequest,
} from "@meerkat/protocol";

export type SessionExtensionNotice = Extract<PiExtensionUiRequest, { method: "notify" }>;

export interface SessionExtensionWidget {
  readonly lines: readonly string[];
  readonly placement: "aboveEditor" | "belowEditor";
}

/** 尚未提交的本轮作答，按会话与请求隔离，仅保留在前端内存。 */
export interface SessionQuestionnaireDraft {
  readonly requestId: string;
  readonly currentIndex: number;
  readonly answers: Readonly<Record<string, SessionQuestionAnswer>>;
}

/** Session 交互的投影状态，与消息、工具历史和连接状态分开维护。 */
export interface SessionUiState {
  readonly pendingUiRequest: SessionUiRequest | null;
  readonly questionnaireDraft: SessionQuestionnaireDraft | null;
  readonly extensionNotices: readonly SessionExtensionNotice[];
  readonly extensionStatuses: Readonly<Record<string, string>>;
  readonly extensionWidgets: Readonly<Record<string, SessionExtensionWidget>>;
  readonly extensionTitle: string | null;
}

/** 同一请求的快照刷新保留草稿；完成或换题轮时清理旧输入。 */
export function questionnaireDraftFor(
  request: SessionUiRequest | null,
  previous: SessionQuestionnaireDraft | null | undefined,
): SessionQuestionnaireDraft | null {
  if (request?.method !== "questionnaire") return null;
  return previous?.requestId === request.id
    ? previous
    : { requestId: request.id, currentIndex: 0, answers: {} };
}

/** 合并实时交互请求；非交互消息只更新自己的状态，不清除待回答草稿。 */
export function applyExtensionUi<T extends SessionUiState>(view: T, request: SessionUiRequest): T {
  if (["select", "confirm", "input", "editor", "questionnaire"].includes(request.method))
    return {
      ...view,
      pendingUiRequest: request,
      questionnaireDraft: questionnaireDraftFor(request, view.questionnaireDraft),
    };
  if (request.method === "notify") {
    return {
      ...view,
      extensionNotices: [...view.extensionNotices.slice(-4), request],
    };
  }
  if (request.method === "setStatus") {
    const extensionStatuses =
      request.statusText === undefined
        ? Object.fromEntries(
            Object.entries(view.extensionStatuses).filter(([key]) => key !== request.statusKey),
          )
        : { ...view.extensionStatuses, [request.statusKey]: request.statusText };
    return { ...view, extensionStatuses };
  }
  if (request.method === "setWidget") {
    const extensionWidgets =
      request.widgetLines === undefined
        ? Object.fromEntries(
            Object.entries(view.extensionWidgets).filter(([key]) => key !== request.widgetKey),
          )
        : {
            ...view.extensionWidgets,
            [request.widgetKey]: {
              lines: request.widgetLines,
              placement: request.widgetPlacement ?? "aboveEditor",
            },
          };
    return { ...view, extensionWidgets };
  }
  if (request.method === "setTitle") return { ...view, extensionTitle: request.title };
  return view;
}

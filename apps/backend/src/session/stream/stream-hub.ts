import type { AgentSessionEvent, SessionEntry } from "@earendil-works/pi-coding-agent";
import type {
  PiAgentSessionEvent,
  PiExtensionError,
  SessionUiRequest,
  PiSessionStreamEvent,
  SessionMessageQueue,
  SessionState,
} from "@meerkat/protocol";
import { serializePiSessionEvent } from "./event-serializer.js";
import type { ToolProgressEvent } from "../tools/tool-progress.js";

const omittedPiEvents = new Set([
  "message_update",
  "message_end",
  "tool_execution_end",
  "turn_end",
  "agent_end",
  "entry_appended",
  "queue_update",
]);

export type SessionStreamFrame =
  | { event: "state"; data: SessionState }
  | { event: "queue"; data: SessionMessageQueue }
  | { event: "pi"; data: PiAgentSessionEvent }
  | { event: "extension_ui"; data: SessionUiRequest }
  | { event: "extension_error"; data: PiExtensionError };

/** 将 Host 状态和临时进度投影到持久事件流；正文通过已提交 Entry 引用读取。 */
export class SessionStreamHub {
  public constructor(
    private readonly observer: {
      hasSubscribers: () => boolean;
      publishEntry: (entry: SessionEntry) => void;
      publishToolProgress: (event: ToolProgressEvent) => void;
      publish: (frame: SessionStreamFrame) => void;
    },
  ) {}

  /** 发布已提交 Entry 的引用，不复制正文。 */
  public publishEntry(entry: SessionEntry): void {
    this.observer.publishEntry(entry);
  }

  /** 有订阅者时才构建状态，元数据同步由 Host 独立完成。 */
  public publishState(createState: () => SessionState): void {
    if (this.observer.hasSubscribers())
      this.observer.publish({ event: "state", data: createState() });
  }

  /** 只发送待发送队列，保留客户端当前运行和草稿状态。 */
  public publishQueue(createQueue: () => SessionMessageQueue): void {
    if (this.observer.hasSubscribers())
      this.observer.publish({ event: "queue", data: createQueue() });
  }

  /** 工具仅发布有界进度；已提交 Entry 由引用通道传递，模型增量由持久事件和预览通道传递。 */
  public publishAgentEvent(event: AgentSessionEvent): void {
    if (!this.observer.hasSubscribers()) return;
    if (event.type === "tool_execution_start" || event.type === "tool_execution_update") {
      this.observer.publishToolProgress(event);
    } else if (!omittedPiEvents.has(event.type)) {
      this.observer.publish({
        event: "pi",
        data: serializePiSessionEvent(
          event.type === "compaction_end" ? { ...event, result: undefined } : event,
        ),
      });
    }
  }

  /** 发布当前 UI 请求或扩展通知，不推进持久游标。 */
  public publish(event: PiSessionStreamEvent | SessionUiRequest): void {
    const frame: SessionStreamFrame =
      event.type === "extension_ui_request" ||
      event.type === "session_questionnaire_request" ||
      event.type === "session_tool_approval_request"
        ? { event: "extension_ui", data: event }
        : event.type === "extension_error"
          ? { event: "extension_error", data: event }
          : { event: "pi", data: event };
    this.observer.publish(frame);
  }
}

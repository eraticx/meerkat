import type {
  PiAgentSessionEvent,
  PiExtensionError,
  SessionUiRequest,
  SessionMessageQueue,
  SessionSnapshot,
  SessionState,
  SessionPerformance,
  PiAssistantMessage,
  PiSessionEntry,
  RunHandle,
  ToolInvocationBatch,
} from "@meerkat/protocol";
import type { ToolExecutionEvent } from "./session-tool-state";

/** Desktop projection frames; runtime cursors are distinct from Pi Entry identities and previews. */
export type SessionDisplayFrame =
  | { event: "snapshot"; data: SessionSnapshot }
  | { event: "state"; data: SessionState }
  | { event: "queue"; data: SessionMessageQueue }
  | { event: "performance"; data: SessionPerformance }
  | { event: "pi"; data: PiAgentSessionEvent }
  | { event: "extension_ui"; data: SessionUiRequest }
  | { event: "extension_error"; data: PiExtensionError }
  | RuntimeDisplayFrame;
export type RuntimeDisplayFrame =
  | {
      event: "runtime_tool";
      data: {
        messageId: string;
        invocationId: string;
        atRecordId: string;
        event: ToolExecutionEvent;
      };
    }
  | { event: "runtime_invocations"; data: ToolInvocationBatch }
  | { event: "runtime_body_queue"; data: readonly string[] }
  | { event: "runtime_control"; data: { recordId: string; run: RunHandle | null } }
  | { event: "runtime_draft"; data: PiAssistantMessage | null }
  | { event: "runtime_entry"; data: PiSessionEntry };

import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

/** Stable observation stages for failures at Host and Run boundaries. */
export type RunFailureStage =
  | "entry_persistence"
  | "model_dispatch"
  | "model_output"
  | "tool_dispatch"
  | "stream_persistence"
  | "tool_execution"
  | "run_control"
  | "run_finalization"
  | "tool_recovery"
  | "runtime_event";

/** Classifies failures raised while processing a Pi event, not the event outcome itself. */
export function eventFailureStage(event: AgentSessionEvent): RunFailureStage {
  if (event.type === "message_update") return "model_output";
  if (
    event.type === "tool_execution_start" ||
    event.type === "tool_execution_update" ||
    event.type === "tool_execution_end"
  )
    return "tool_execution";
  if (event.type === "message_end") return "entry_persistence";
  return "runtime_event";
}

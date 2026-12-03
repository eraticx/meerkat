import { runtimeLiveFrameSchema } from "@meerkat/protocol";
import type { SessionHostOptions } from "./host-types.js";
import type { SessionRunLifecycle } from "../execution/run-lifecycle.js";
import { SessionStreamHub } from "../stream/stream-hub.js";
import { projectToolProgress } from "../tools/tool-progress.js";

/**
 * Publishes committed product/UI/progress projections without pinning a Host for replay.
 * Model text follows the separate response/offset buffer; transient tool progress carries its internal ID.
 */
export function createHostStream(
  options: Pick<SessionHostOptions, "repository" | "manager">,
  runs: () => SessionRunLifecycle,
): SessionStreamHub {
  const storage = options.repository.runtime;
  const sessionId = options.manager.getSessionId();
  return new SessionStreamHub({
    hasSubscribers: () => storage.changes.hasLiveSubscribers(sessionId),
    publishToolProgress: (event) => {
      if (!storage.changes.hasLiveSubscribers(sessionId)) return;
      const origin = runs().tools.origin(event.toolCallId);
      if (!origin) throw new Error("Tool progress has no captured invocation identity.");
      storage.changes.publishLive(
        runtimeLiveFrameSchema.parse({
          sessionId,
          runId: runs().currentRun?.id ?? null,
          toolInvocationId: origin.id,
          messageId: origin.messageId,
          atRecordId: storage.latestRecordId(sessionId),
          frame: { event: "tool_progress", data: projectToolProgress(event) },
        }),
      );
    },
    publishEntry: (entry) => {
      if (!storage.changes.hasLiveSubscribers(sessionId)) return;
      storage.changes.publishLive(
        runtimeLiveFrameSchema.parse({
          sessionId,
          runId: runs().currentRun?.id ?? null,
          toolInvocationId: null,
          atRecordId: storage.latestRecordId(sessionId),
          frame: {
            event: "entry_reference",
            data: storage.inspection.entryReference(sessionId, entry.id),
          },
        }),
      );
    },
    publish: (frame) => {
      if (!storage.changes.hasLiveSubscribers(sessionId)) return;
      if (frame.event === "pi" && frame.data.type === "message_update") return;
      // 已提交的消息和扩展 Entry 已发布引用，不能再转发协议禁止的原始正文事件。
      if (
        frame.event === "pi" &&
        (frame.data.type === "message_end" ||
          frame.data.type === "tool_execution_end" ||
          frame.data.type === "turn_end" ||
          frame.data.type === "agent_end" ||
          frame.data.type === "entry_appended")
      )
        return;
      storage.changes.publishLive(
        runtimeLiveFrameSchema.parse({
          sessionId,
          runId: runs().currentRun?.id ?? null,
          toolInvocationId: null,
          atRecordId: storage.latestRecordId(sessionId),
          frame:
            frame.event === "pi" && frame.data.type === "compaction_end"
              ? { event: "pi", data: { ...frame.data, result: undefined } }
              : frame,
        }),
      );
    },
  });
}

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { ActiveRunOperation } from "./run-control.js";
import type { RuntimeTransaction } from "../runtime/runtime-transaction.js";
import { inconsistent } from "../runtime/runtime-sql.js";

/** Associates one complete committed message with its Run and closes the current model response. */
export function recordRunMessage(
  transaction: RuntimeTransaction,
  sessionId: string,
  operation: ActiveRunOperation,
  entry: SessionEntry,
): void {
  if (entry.type !== "message" && entry.type !== "custom_message") return;
  if (!operation.runId) throw inconsistent("消息缺少 Run。");
  const scope = { sessionId, runId: operation.runId, toolInvocationId: null };
  const assistant = entry.type === "message" && entry.message.role === "assistant";
  transaction.emit(scope, {
    type: "message.committed",
    data: { version: 1, entryId: entry.id, responseKey: assistant ? operation.responseKey : null },
  });
  if (entry.type === "message" && entry.message.role === "assistant") {
    operation.lastStopReason = entry.message.stopReason;
    if (operation.responseKey)
      transaction.emit(scope, {
        type: "model.request_finished",
        data: {
          version: 1,
          responseKey: operation.responseKey,
          stopReason: entry.message.stopReason,
          entryId: entry.id,
        },
      });
    operation.responseKey = null;
  }
}

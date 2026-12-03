import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ToolInvocationSummary } from "@meerkat/protocol";
import { piEntryTypeSql } from "../../storage/run-event-type.js";
import { inconsistent, rowNullableText, rowText, type RuntimeRow } from "../runtime/runtime-sql.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import { sessionEntry } from "../history/session-history.js";

type MessageEntry = Extract<SessionEntry, { type: "message" }>;
interface Candidate {
  tailId: string;
  failure: MessageEntry | null;
  selected: boolean;
}

/** Native results must stay on a proven continuation of their original Assistant batch. */
export type ToolRecoveryBranch = Candidate;

/**
 * Reads only the original batch's trailing subtree through the Pi parent index.
 * Persisted result bindings must form its exact Pi-ordered prefix; ambiguous branches fail closed.
 */
export function locateToolRecoveryBranch(
  storage: SessionRuntimeStorage,
  manager: SessionManager,
  roots: readonly Pick<ToolInvocationSummary, "messageId" | "runId">[],
): ToolRecoveryBranch {
  const root = roots[0];
  const sessionId = manager.getSessionId();
  if (!root || roots.some((call) => call.messageId !== root.messageId || call.runId !== root.runId))
    throw inconsistent("未完成根调用跨 Assistant 批次，无法安全恢复分支。");
  const origin = sessionEntry(manager, root.messageId);
  if (origin?.type !== "message" || origin.message.role !== "assistant")
    throw inconsistent("未完成调用的原始 Assistant 缺失。");
  const calls = origin.message.content.flatMap((block) =>
    block.type === "toolCall" ? [block] : [],
  );
  const declarations = new Map(calls.map((call) => [call.id, call]));
  const rows = storage.sql
    .statement(
      `SELECT invocation.*, result.data_json AS result_json
    FROM tool_invocation invocation LEFT JOIN run_event result
      ON result.session_id = invocation.session_id AND result.tool_invocation_id = invocation.id
      AND result.type = 'tool.result_committed'
    WHERE invocation.session_id = ? AND invocation.event_id = (
      SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?
    ) AND invocation.parent_invocation_id IS NULL`,
    )
    .all(sessionId, sessionId, root.messageId) as RuntimeRow[];
  const bindings = new Map<string, string | null>();
  for (const row of rows) {
    const callId = rowText(row, "tool_call_id");
    const block = declarations.get(callId);
    if (
      !block ||
      block.name !== rowText(row, "tool_name") ||
      rowNullableText(row, "run_id") !== root.runId
    )
      throw inconsistent("恢复批次的声明和调用身份不一致。");
    let entryId: string | null = null;
    if (typeof row["result_json"] === "string") {
      const data = JSON.parse(row["result_json"]) as Record<string, unknown>;
      if (
        data["version"] !== 1 ||
        data["messageId"] !== root.messageId ||
        data["toolCallId"] !== callId ||
        typeof data["entryId"] !== "string" ||
        !data["entryId"]
      )
        throw inconsistent("恢复批次的结果关联无效。");
      entryId = data["entryId"];
    }
    bindings.set(callId, entryId);
  }
  if (bindings.size !== calls.length || new Set(calls.map(({ id }) => id)).size !== calls.length)
    throw inconsistent("恢复批次的调用集合不完整或身份重复。");
  const links = storage.sql
    .statement(
      `WITH RECURSIVE trail(entry_id, parent_id, pi_type, role, stop_reason) AS (
    SELECT run_event.entry_id, run_event.parent_entry_id,
      ${piEntryTypeSql("run_event")}, json_extract(data_json, '$.message.role'), json_extract(data_json, '$.message.stopReason')
    FROM run_event WHERE session_id = @sessionId AND run_event.entry_id IS NOT NULL AND run_event.entry_id = @messageId
    UNION
    SELECT body.entry_id, body.parent_entry_id,
      ${piEntryTypeSql("body")}, json_extract(body.data_json, '$.message.role'), json_extract(body.data_json, '$.message.stopReason')
    FROM trail JOIN run_event body ON body.session_id = @sessionId AND body.entry_id IS NOT NULL
      AND body.parent_entry_id = trail.entry_id
    WHERE trail.pi_type NOT IN ('compaction', 'branch_summary', 'context_edit', 'custom_message')
      AND (trail.pi_type <> 'message' OR trail.entry_id = @messageId OR trail.role = 'toolResult'
        OR (trail.role = 'assistant' AND trail.stop_reason IN ('error', 'aborted')))
  ) SELECT entry_id, parent_id FROM trail`,
    )
    .all({ sessionId, messageId: root.messageId }) as RuntimeRow[];
  const children = new Map<string, string[]>();
  for (const row of links) {
    const id = rowText(row, "entry_id");
    const parentId = rowNullableText(row, "parent_id");
    if (id === origin.id || parentId === null) continue;
    const ids = children.get(parentId) ?? [];
    ids.push(id);
    children.set(parentId, ids);
  }
  const originalLeafId = manager.getLeafId();
  const savedCount = [...bindings.values()].filter((id) => id !== null).length;
  const candidates: Candidate[] = [];
  const stack = [
    { id: origin.id, count: 0, failure: null as MessageEntry | null, selected: false },
  ];
  while (stack.length) {
    const current = stack.pop();
    if (!current) break;
    const entry = sessionEntry(manager, current.id);
    if (!entry) throw inconsistent("恢复分支的原生条目缺失。");
    let { count, failure } = current;
    if (entry.id !== origin.id && entry.type === "message") {
      if (entry.message.role === "toolResult" && !failure) {
        const expected = calls[count];
        if (
          !expected ||
          entry.message.toolCallId !== expected.id ||
          entry.message.toolName !== expected.name ||
          bindings.get(expected.id) !== entry.id
        )
          continue;
        count += 1;
      } else if (
        entry.message.role === "assistant" &&
        !failure &&
        ["error", "aborted"].includes(entry.message.stopReason) &&
        !entry.message.content.some((block) => block.type === "toolCall")
      )
        failure = entry;
      else continue;
    } else if (
      entry.id !== origin.id &&
      ["compaction", "branch_summary", "context_edit", "custom_message"].includes(entry.type)
    )
      continue;
    const selected = current.selected || entry.id === originalLeafId;
    const descendants = children.get(entry.id) ?? [];
    if (!descendants.length && count === savedCount)
      candidates.push({ tailId: entry.id, failure, selected });
    for (const id of descendants) stack.push({ id, count, failure, selected });
  }
  const preferred = candidates.filter(({ selected }) => selected);
  const choices = preferred.length ? preferred : candidates;
  if (choices.length !== 1) throw inconsistent("未完成调用无法确定唯一恢复分支，禁止猜测或重放。");
  const selected = choices[0];
  if (!selected) throw inconsistent("未完成调用没有合法的恢复尾部。");
  return selected;
}

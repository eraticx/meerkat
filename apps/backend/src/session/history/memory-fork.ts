import { SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { ApiServiceError } from "../../server/errors.js";
import { SessionBusyError } from "../errors.js";
import { SessionPlans } from "../planning/plan-documents.js";
import { initializeForkTaskGroups } from "../tasks/task-history.js";
import { sessionEntry, sessionEntries } from "./session-history.js";

/** Prepares an isolated native fork and copies its plan files while the caller owns Host exclusivity. */
export async function prepareSessionFork(
  session: AgentSession,
  entryId: string,
  position: "before" | "at",
  sessionsDirectory: string,
) {
  if (session.getSteeringMessages().length || session.getFollowUpMessages().length)
    throw new SessionBusyError();
  const result = prepareMemoryFork(session.sessionManager, entryId, position);
  await new SessionPlans(session.sessionManager, sessionsDirectory).copyTo(result.manager);
  initializeForkTaskGroups(result.manager);
  return result;
}

/** Prepares Pi's branch extraction on an isolated copy, leaving the source Host untouched. */
export function prepareMemoryFork(
  source: SessionManager,
  entryId: string,
  position: "before" | "at",
) {
  const selected = sessionEntry(source, entryId);
  if (!selected) throw new ApiServiceError("SESSION_ENTRY_CURSOR_INVALID", "分叉目标不存在。");
  if (position === "before" && (selected.type !== "message" || selected.message.role !== "user"))
    throw new ApiServiceError("INVALID_REQUEST", "只能在用户消息之前创建分叉。");
  const leafId = position === "at" ? entryId : selected.parentId;
  const header = source.getHeader();
  if (!header) throw new Error("Pi Session header is unavailable.");
  const manager =
    leafId === null
      ? SessionManager.inMemory(source.getCwd())
      : SessionManager.inMemory(
          source.getCwd(),
          { id: source.getSessionId() },
          structuredClone([header, ...sessionEntries(source)]),
        );
  if (leafId !== null) manager.createBranchedSession(leafId);
  const selectedText =
    position === "before" && selected.type === "message" && selected.message.role === "user"
      ? typeof selected.message.content === "string"
        ? selected.message.content
        : selected.message.content
            .filter((block) => block.type === "text")
            .map((block) => block.text)
            .join("\n")
      : undefined;
  return { manager, ...(selectedText !== undefined ? { selectedText } : {}) };
}

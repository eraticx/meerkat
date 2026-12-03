import { SessionManager, type FileEntry } from "@earendil-works/pi-coding-agent";
import { IMAGE_REQUEST_INTENT } from "@meerkat/protocol";
import { bindSessionHistory } from "../history/session-history.js";
import { NativeSessionQueries } from "../history/native-queries.js";
import type { SessionRuntimeStorage } from "./runtime-storage.js";
import { inconsistent } from "./runtime-sql.js";

/** Restores only the effective compaction window; canonical identities and archive reads stay unchanged. */
export function restoreRuntimeWindow(
  storage: SessionRuntimeStorage,
  sessionId: string,
  cwd: string,
  leafId: string | null,
  options: { excludedIds?: ReadonlySet<string> } = {},
): SessionManager {
  const header = storage.header(sessionId);
  const links = [...new NativeSessionQueries(storage).ancestors(sessionId, leafId)].reverse();
  const excludedIds = options.excludedIds ?? new Set<string>();
  const identities = new Set<string>();
  const records = new Map<string, FileEntry>();
  // Official Pi retains the entire parent chain and reserves IDs. Outside the effective window,
  // valid custom nodes carry only identity metadata; canonical bodies remain exclusively in SQLite.
  for (const value of storage.sql
    .statement(
      `SELECT entry_id, parent_entry_id, json_extract(data_json, '$.timestamp') AS timestamp
       FROM run_event WHERE session_id = ? AND entry_id IS NOT NULL ORDER BY id`,
    )
    .iterate(sessionId)) {
    const row = value as { entry_id: string; parent_entry_id: string | null; timestamp: string };
    if (excludedIds.has(row.entry_id)) continue;
    identities.add(row.entry_id);
    records.set(row.entry_id, {
      type: "custom",
      customType: "custom.runtime_identity",
      id: row.entry_id,
      parentId: row.parent_entry_id,
      timestamp: row.timestamp,
    });
  }
  const compactionLink = links.findLast((link) => link.type === "compaction");
  const compaction = compactionLink ? storage.getEntry(sessionId, compactionLink.id) : null;
  if (compaction && compaction.type !== "compaction") throw inconsistent("压缩记录分类不一致。");
  const startId = compaction?.type === "compaction" ? compaction.firstKeptEntryId : null;
  const start = startId === null ? 0 : links.findIndex((link) => link.id === startId);
  if (start < 0) throw inconsistent("压缩保留起点不属于当前路径。");
  const retained = new Set(links.slice(start).map((link) => link.id));
  if (compaction) retained.add(compaction.id);
  // Runtime settings must survive a summary even when their original entries precede the window.
  for (const type of ["model_change", "thinking_level_change", "session_info"]) {
    const link = links.findLast((entry) => entry.type === type);
    if (link) retained.add(link.id);
  }
  const latestAssistant = links.findLast(
    (link) => link.type === "message" && link.role === "assistant",
  );
  if (latestAssistant) retained.add(latestAssistant.id);
  // Extension-owned state is opaque: retain it rather than silently losing extension semantics.
  for (const link of links) {
    if (link.type === "custom" && link.customType && !link.customType.startsWith("custom."))
      retained.add(link.id);
  }
  const latestUser = links.findLast((link) => link.type === "message" && link.role === "user");
  const intent = latestUser?.parentId
    ? links.find((link) => link.id === latestUser.parentId)
    : null;
  if (latestUser && intent?.customType === IMAGE_REQUEST_INTENT) {
    // Image reception reconciliation needs its exact declaration/result chain, not replay permission.
    const turnStart = links.findIndex((link) => link.id === latestUser.id);
    for (const link of links.slice(Math.max(0, turnStart - 2))) retained.add(link.id);
  }
  for (const link of links) {
    if (!retained.has(link.id)) continue;
    const entry = storage.getEntry(sessionId, link.id);
    if (!entry) throw inconsistent("运行窗口正文缺失。");
    records.set(entry.id, entry);
    identities.delete(entry.id);
  }
  const manager = SessionManager.inMemory(cwd, { id: sessionId }, [header, ...records.values()]);
  bindSessionHistory(manager, storage, identities, excludedIds);
  if (leafId === null) manager.resetLeaf();
  else manager.branch(leafId);
  return manager;
}

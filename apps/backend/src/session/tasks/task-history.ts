import type { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  TASK_GROUP_STATE_ENTRY_TYPE,
  taskGroupStateEntrySchema,
  type TaskGroupStateEntry,
} from "@meerkat/protocol";
import { sessionBranch } from "../history/session-history.js";

/**
 * 在隔离分叉中追加任务初始化事实；只继承所选路径的新版状态，不继承执行许可。
 * @param manager 尚未写入数据库的新会话 manager，自增行身份由后续建表投影生成。
 */
export function initializeForkTaskGroups(manager: SessionManager): void {
  const latest = new Map<string, TaskGroupStateEntry>();
  for (const entry of sessionBranch(manager)) {
    if (entry.type !== "custom" || entry.customType !== TASK_GROUP_STATE_ENTRY_TYPE) continue;
    const state = taskGroupStateEntrySchema.parse(entry.data);
    latest.set(state.group.groupId, state);
  }
  const updatedAt = new Date().toISOString();
  for (const state of latest.values()) {
    manager.appendCustomEntry(TASK_GROUP_STATE_ENTRY_TYPE, {
      version: 1,
      reason: "forked",
      group: {
        ...state.group,
        status: state.group.status === "active" ? "paused" : state.group.status,
        lastRunId: null,
        revision: state.group.revision + 1,
        updatedAt,
      },
    });
  }
}

import { IMAGE_GENERATION_TOOL, type PiSessionEntry, type SessionHistory } from "@meerkat/protocol";

import { mergeImageRequests } from "@/features/image-generation/state/session-image-state";

/** 单次向上翻页期望凑足的可见展示单元数；普通聊天 1 页即可达到，工具密集场景自动连拉补足。 */
export const HISTORY_BATCH_TARGET_VISIBLE_UNITS = 24;

/** 单次向上翻页最多连续拉取的后端分页数，防止超长连续工具链导致请求与内存失控。 */
export const HISTORY_BATCH_MAX_PAGES = 6;

/**
 * 按渲染折叠规则粗略统计历史条目可产生的可见展示单元数，用于决定是否继续连拉更早分页。
 *
 * 与 UI 展示保持一致：用户消息、非空助手正文段与计划/图片卡片按独立块计权，
 * 连续折叠的工具调用与思考整段合并为单个低高度行，不按原始 Entry 条数重复累加。
 *
 * @param entries - 按分支从旧到新排列的历史 Entry。
 * @returns 估算的可见展示单元数，非负数值。
 */
export function countVisibleHistoryUnits(entries: readonly PiSessionEntry[]): number {
  let units = 0;
  let inToolRun = false;
  let hasLooseThinking = false;

  const flushToolRun = () => {
    if (inToolRun) {
      units += 0.5;
      inToolRun = false;
    }
    if (hasLooseThinking) {
      units += 0.5;
      hasLooseThinking = false;
    }
  };

  for (const entry of entries) {
    if (entry.type === "compaction" || entry.type === "branch_summary") {
      flushToolRun();
      continue;
    }
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.role === "user" || (message.role === "custom" && message.display)) {
      flushToolRun();
      units += 1;
      continue;
    }
    if (message.role === "assistant") {
      for (const block of message.content) {
        if (block.type === "text") {
          if (!block.text.trim()) continue;
          flushToolRun();
          units += 1;
        } else if (block.type === "thinking") {
          if (block.thinking.trim() && !inToolRun) hasLooseThinking = true;
        } else if (block.type === "toolCall") {
          if (block.name === IMAGE_GENERATION_TOOL) {
            flushToolRun();
            units += 2;
          } else {
            hasLooseThinking = false;
            inToolRun = true;
          }
        }
      }
      continue;
    }
    if (message.role === "toolResult" && message.toolName === "write_plan" && !message.isError) {
      units += 1;
    }
  }

  flushToolRun();
  return units;
}

/**
 * 校验并拼接相邻的两段历史分支页，使多页请求可作为单次前插提交。
 *
 * @param older - 更早一页历史，其末尾必须直接指向 `newer` 首条的 `parentId`。
 * @param newer - 较新一页历史（或已合并的前序批次）。
 * @returns 合并后的连续历史页；任一页为空、分支叶不一致或父链不连续时返回 `null`。
 */
export function mergeHistoryPages(
  older: SessionHistory,
  newer: SessionHistory,
): SessionHistory | null {
  const olderFirst = older.entries[0];
  const olderLast = older.entries.at(-1);
  const newerFirst = newer.entries[0];
  if (
    !olderFirst ||
    !olderLast ||
    !newerFirst ||
    !older.leafId ||
    older.leafId !== newer.leafId ||
    olderLast.id !== newerFirst.parentId
  ) {
    return null;
  }
  const existing = new Set(newer.entries.map(({ id }) => id));
  const entries = [...older.entries.filter(({ id }) => !existing.has(id)), ...newer.entries];
  const imageRequests = mergeImageRequests(newer.imageRequests ?? [], older.imageRequests ?? []);
  return {
    entries,
    leafId: older.leafId,
    nextCursor: older.nextCursor,
    leadingContinuation: older.leadingContinuation,
    ...(imageRequests.length ? { imageRequests: [...imageRequests] } : {}),
  };
}

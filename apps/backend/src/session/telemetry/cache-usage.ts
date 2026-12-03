import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/**
 * 按完整分支的成功模型调用累计输入 token 命中率，排除首个有输入用量的调用作为预热。
 * 忽略失败、中断及辅助摘要用量；预热后无有效输入时返回 null。
 */
export function collectCacheHitPercentage(entries: readonly SessionEntry[]): number | null {
  let warmedUp = false;
  let totalInput = 0;
  let totalCacheRead = 0;
  for (const entry of entries) {
    if (
      entry.type !== "message" ||
      entry.message.role !== "assistant" ||
      !["stop", "length", "toolUse"].includes(entry.message.stopReason)
    ) {
      continue;
    }
    const usage = entry.message.usage;
    const input = usage.input + usage.cacheRead + usage.cacheWrite;
    if (input <= 0) continue;
    if (!warmedUp) {
      warmedUp = true;
      continue;
    }
    totalInput += input;
    totalCacheRead += usage.cacheRead;
  }
  return totalInput > 0 ? Math.min(100, Math.round((totalCacheRead / totalInput) * 100)) : null;
}

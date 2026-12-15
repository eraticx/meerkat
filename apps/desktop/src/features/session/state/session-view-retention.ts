import type { SessionView } from "./session-store";

/** 内存中最多保留的完整会话历史视图数（当前选中会话 + 最近访问的非活跃会话）。 */
export const MAX_RETAINED_SESSION_VIEWS = 3;

/** 将最新访问的会话移到 LRU 队列头部；空会话 ID 不改变顺序。 */
export function touchRecentViews(
  recentViewIds: readonly string[],
  sessionId: string | null,
): readonly string[] {
  if (!sessionId || recentViewIds[0] === sessionId) return recentViewIds;
  return [sessionId, ...recentViewIds.filter((id) => id !== sessionId)];
}

/** 判断视图是否持有完整对话历史或工具等重型渲染状态。 */
function isHeavySessionView(view: SessionView): boolean {
  return (
    view.hasSnapshot ||
    view.entries.length > 0 ||
    view.imageRequests.length > 0 ||
    view.plans.length > 0 ||
    view.streamingMessage !== null ||
    Object.keys(view.tools).length > 0 ||
    Object.keys(view.toolInvocations).length > 0
  );
}

/** 移除已不在当前会话列表中的非活跃视图，避免已删除或归档会话继续占用内存。 */
export function dropUnknownSessionViews(
  views: Readonly<Record<string, SessionView>>,
  knownIds: ReadonlySet<string>,
  selectedSessionId: string | null,
): Readonly<Record<string, SessionView>> {
  const entries = Object.entries(views);
  const kept = entries.filter(
    ([id, view]) => knownIds.has(id) || id === selectedSessionId || view.isConnected,
  );
  return kept.length === entries.length ? views : Object.fromEntries(kept);
}

/**
 * 按 LRU 淘汰超出保留窗口的非活跃完整会话视图。
 * 正在运行的后台会话仅裁剪为轻量运行态（保留 `isActive` 与 `acceptedRun`），其余直接释放；
 * 切回已释放会话时由 SSE 权威快照重新水合。
 */
export function pruneSessionViews(
  views: Readonly<Record<string, SessionView>>,
  recentViewIds: readonly string[],
  selectedSessionId: string | null,
  createEmptyView: () => SessionView,
): Readonly<Record<string, SessionView>> {
  const retained = new Set<string>();
  if (selectedSessionId) retained.add(selectedSessionId);
  for (const [id, view] of Object.entries(views)) {
    if (view.isConnected) retained.add(id);
  }
  for (const id of recentViewIds) {
    if (retained.size >= MAX_RETAINED_SESSION_VIEWS) break;
    const view = views[id];
    if (view && isHeavySessionView(view)) retained.add(id);
  }

  let changed = false;
  const nextEntries: Array<[string, SessionView]> = [];
  for (const [id, view] of Object.entries(views)) {
    if (retained.has(id) || !isHeavySessionView(view)) {
      nextEntries.push([id, view]);
      continue;
    }
    changed = true;
    if (view.isActive || view.acceptedRun !== null) {
      nextEntries.push([
        id,
        {
          ...createEmptyView(),
          isActive: view.isActive,
          acceptedRun: view.acceptedRun,
        },
      ]);
    }
  }
  return changed ? Object.fromEntries(nextEntries) : views;
}

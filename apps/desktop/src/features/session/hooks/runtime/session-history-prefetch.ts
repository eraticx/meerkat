import { getLatestSessionHistory } from "@meerkat/local-client";
import type { SessionNotificationPage } from "@meerkat/protocol";
import { useSessionStore, type SessionView } from "@/features/session/state/session-store";

/** 仅保留仍在 LRU 中的会话标识；正文直接落入已有视图，不另建历史缓存。 */
interface PendingHistory {
  readonly completion: bigint;
  readonly entries: SessionView["entries"];
  readonly leafId: string | null;
}

type State = ReturnType<typeof useSessionStore.getState>;

/** 选中或淘汰立即撤销资格；切走时详情流的清理可能晚于概览通知。 */
function retained(state: State, id: string): SessionView | undefined {
  const view = state.views[id];
  if (
    state.selectedSessionId === id ||
    !view?.hasSnapshot ||
    !state.recentViewIds.includes(id) ||
    !state.sessions.some((session) => session.sessionId === id && !session.archived) ||
    state.overview.get(id)?.archived
  )
    return;
  return view;
}

/** 串行预取最近会话首页。通知决定是否需要读，Host 忙闲决定何时读。 */
export class SessionHistoryPrefetch {
  private readonly pending = new Map<string, PendingHistory>();
  private readonly invalidated = new Map<string, bigint>();
  private readonly recovering = new Set<string>();
  private running: { id: string; controller: AbortController } | undefined;
  private ready = false;
  private drainingPages = false;

  /** 断线及卸载释放在途请求，保留需要在下次基线校正的会话 ID。 */
  public disconnect(): void {
    this.ready = false;
    const state = useSessionStore.getState();
    for (const id of state.recentViewIds) {
      const view = retained(state, id);
      if (view && (view.isActive || view.historyStale || this.pending.has(id)))
        this.recovering.add(id);
    }
    this.running?.controller.abort();
    this.pending.clear();
    this.invalidated.clear();
  }

  /** 基线完成后等通知积压排空，防止对同一会话的历史完成记录反复发请求。 */
  public connected(): void {
    this.ready = true;
    this.drainingPages = true;
  }

  /** 取消新 Run 或分支变更前的任务；旧通知迟到时不能重新激活它。 */
  public invalidate(id: string, at?: string): void {
    this.recovering.delete(id);
    this.pending.delete(id);
    if (at && useSessionStore.getState().views[id]?.hasSnapshot)
      this.invalidated.set(id, BigInt(at));
    else this.invalidated.delete(id);
    if (this.running?.id === id) this.running.controller.abort();
  }

  /** 先接收原始完成 ID，再由通知 Store 独立处理已读和水位。 */
  public receive(page: SessionNotificationPage): void {
    // 标记过期会同步触发 Store 订阅；收齐本轮所有完成记录后再开始读取。
    this.drainingPages = true;
    for (const notification of page.notifications) {
      if (notification.type !== "run.completed") continue;
      this.enqueue(notification.sessionId, BigInt(notification.id));
    }
    if (!page.hasMore) {
      const state = useSessionStore.getState();
      for (const id of this.recovering) {
        if (state.overview.get(id)?.isActive === false && !this.pending.has(id))
          this.enqueue(id, 0n);
      }
      this.recovering.clear();
      this.drainingPages = false;
      this.sync(useSessionStore.getState());
    }
  }

  private enqueue(id: string, completion: bigint): void {
    const state = useSessionStore.getState();
    const view = retained(state, id);
    if (!view || !state.overview.has(id)) return;
    if (
      completion &&
      (completion <= (this.invalidated.get(id) ?? 0n) ||
        completion <= (this.pending.get(id)?.completion ?? 0n))
    )
      return;
    if (
      completion &&
      completion <= BigInt(view.runtimeCursor ?? "0") &&
      !view.historyStale &&
      !view.pendingBodyIds.length &&
      !view.streamingMessage
    )
      return;
    if (this.running?.id === id) this.running.controller.abort();
    state.markHistoryStale(id);
    this.pending.set(id, { completion, entries: view.entries, leafId: view.leafId });
  }

  /** Store 变化时同步撤销已接管或被淘汰的请求；等空闲后再取队列中第一项。 */
  public sync(state: State): void {
    for (const id of this.invalidated.keys())
      if (!state.views[id]?.hasSnapshot) this.invalidated.delete(id);
    for (const id of this.recovering) if (!retained(state, id)) this.recovering.delete(id);
    if (!this.ready) return;
    const foreground = state.selectedSessionId ? state.views[state.selectedSessionId] : undefined;
    // LocalClient 串行解码正文。前台出现缺失引用时让出读取槽，保留其余会话的待办。
    const foregroundReading = Boolean(foreground?.isConnected && foreground.pendingBodyIds.length);
    if (foregroundReading) this.running?.controller.abort();
    for (const [id, job] of this.pending) {
      const view = retained(state, id);
      const summary = state.overview.get(id);
      if (!view || !summary || view.entries !== job.entries || view.leafId !== job.leafId) {
        this.invalidate(id);
        continue;
      }
      if (view.isConnected || view.isActive || summary.isActive) {
        if (this.running?.id === id) this.running.controller.abort();
        continue;
      }
      if (foregroundReading || this.running || this.drainingPages) continue;
      const controller = new AbortController();
      this.running = { id, controller };
      void this.read(id, view, job, controller.signal);
    }
  }

  /** 失效和失败都交给前台快照恢复；迟到的读不能覆盖下一次完成或前台选择。 */
  private async read(
    id: string,
    view: SessionView,
    job: PendingHistory,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const page = await getLatestSessionHistory(id, view.entries, signal);
      if (signal.aborted || this.pending.get(id) !== job) return;
      this.pending.delete(id);
      useSessionStore.getState().applyPrefetchedHistory(id, view, page);
    } catch {
      // 后台读失败保留同步提示，不向当前会话报告错误，也不自动重试。
    } finally {
      if (!signal.aborted && this.pending.get(id) === job) this.pending.delete(id);
      this.running = undefined;
      this.sync(useSessionStore.getState());
    }
  }
}

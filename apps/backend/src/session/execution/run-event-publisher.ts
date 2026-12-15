import type { RuntimeLiveFrame, SessionRuntimeEvent, StreamPreview } from "@meerkat/protocol";

type EventListener = (events: readonly SessionRuntimeEvent[]) => void;
type PreviewListener = (preview: StreamPreview) => void;

/** Owns live Run subscriptions; persistence and replay cursors remain the storage owner's responsibility. */
export class RunEventPublisher {
  private readonly events = new Set<EventListener>();
  private readonly previews = new Set<PreviewListener>();
  private readonly sessionEvents = new Map<string, Set<EventListener>>();
  private readonly sessionPreviews = new Map<string, Set<PreviewListener>>();
  private readonly live = new Map<string, Set<(frame: RuntimeLiveFrame) => void>>();
  private readonly deleted = new Set<(sessionId: string) => void>();
  private readonly overview = new Set<(sessionId: string) => void>();

  /** 监听可能影响导航的忙闲或元数据变化；返回幂等的解除函数。 */
  public onOverview(listener: (sessionId: string) => void): () => void {
    this.overview.add(listener);
    return () => this.overview.delete(listener);
  }

  /** 仅唤醒概览订阅者重读指定会话，不构建详情投影或推进持久游标。 */
  public overviewChanged(sessionId: string): void {
    notify(this.overview, sessionId);
  }

  /** Registers a commit notification listener and returns its idempotent release. */
  public onEvents(listener: EventListener, sessionId?: string): () => void {
    if (sessionId !== undefined) return subscribe(this.sessionEvents, sessionId, listener);
    this.events.add(listener);
    return () => this.events.delete(listener);
  }

  /** Preview subscriptions do not receive or advance a durable cursor. */
  public onPreview(listener: PreviewListener, sessionId?: string): () => void {
    if (sessionId !== undefined) return subscribe(this.sessionPreviews, sessionId, listener);
    this.previews.add(listener);
    return () => this.previews.delete(listener);
  }

  /** Transient product/UI/progress subscriptions share the durable stream's bounded connection queue. */
  public onLive(sessionId: string, listener: (frame: RuntimeLiveFrame) => void): () => void {
    return subscribe(this.live, sessionId, listener);
  }

  /** Avoids constructing a product projection when no durable subscriber needs one. */
  public hasLiveSubscribers(sessionId: string): boolean {
    return (this.live.get(sessionId)?.size ?? 0) > 0;
  }

  /** Publishes owned transient frames; they never alter a persisted record or cursor. */
  public publishLive(frame: RuntimeLiveFrame): void {
    notify(this.live.get(frame.sessionId), frame);
  }

  /** Allows read-only subscriptions to close after their Session has been durably deleted. */
  public onSessionDeleted(listener: (sessionId: string) => void): () => void {
    this.deleted.add(listener);
    return () => this.deleted.delete(listener);
  }

  /** Publishes deletion only after the owning database transaction has committed. */
  public sessionDeleted(sessionId: string): void {
    notify(this.deleted, sessionId);
  }

  /** Publishes only after COMMIT; a broken subscriber is removed without invalidating saved facts. */
  public publish(events: readonly SessionRuntimeEvent[]): void {
    if (!events.length) return;
    notify(this.events, events);
    if (!this.sessionEvents.size) return;
    const grouped = new Map<string, SessionRuntimeEvent[]>();
    for (const event of events) {
      if (!this.sessionEvents.has(event.sessionId)) continue;
      const batch = grouped.get(event.sessionId) ?? [];
      batch.push(event);
      grouped.set(event.sessionId, batch);
    }
    for (const [sessionId, batch] of grouped) notify(this.sessionEvents.get(sessionId), batch);
  }

  public preview(preview: StreamPreview): void {
    notify(this.previews, preview);
    notify(this.sessionPreviews.get(preview.sessionId), preview);
  }

  /** Called only after all model/tool callbacks have drained. */
  public clear(): void {
    this.events.clear();
    this.previews.clear();
    this.sessionEvents.clear();
    this.sessionPreviews.clear();
    this.live.clear();
    this.deleted.clear();
    this.overview.clear();
  }
}

/** Removes empty buckets on disconnect; Session-scoped subscriptions never inspect unrelated output. */
function subscribe<T>(groups: Map<string, Set<T>>, key: string, listener: T): () => void {
  const listeners = groups.get(key) ?? new Set<T>();
  listeners.add(listener);
  groups.set(key, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && groups.get(key) === listeners) groups.delete(key);
  };
}

function notify<T>(listeners: Set<(value: T) => void> | undefined, value: T): void {
  if (!listeners) return;
  for (const listener of listeners) {
    try {
      listener(value);
    } catch {
      listeners.delete(listener);
    }
  }
}

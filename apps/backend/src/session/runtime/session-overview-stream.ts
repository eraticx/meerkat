import {
  OVERVIEW_BATCH_SIZE,
  sessionOverviewFrameSchema,
  type SessionOverview,
  type SessionOverviewFrame,
  type SessionRuntimeEvent,
} from "@meerkat/protocol";
import type { SessionRegistry } from "../registry.js";
import type { SessionRuntimeStorage } from "./runtime-storage.js";
import { readSessionNotifications } from "./session-notifications.js";
import { rowInteger, rowNullableText, rowText, type RuntimeRow } from "./runtime-sql.js";

const SUMMARY_COLUMNS = `SELECT s.session_id, s.title, (s.archived OR coalesce(p.archived, 0)) AS archived
  FROM session s LEFT JOIN project p ON p.id = s.project_id`;
const BATCH_BYTES = 64 * 1024;
const MAX_PENDING_SESSIONS = 2048;

/** 按轻量字段读取列表，不恢复 Pi、工具或正文；连接之间不共享游标。 */
export class SessionOverviewStream implements AsyncIterableIterator<SessionOverviewFrame> {
  private readonly releases: Array<() => void> = [];
  private readonly known = new Map<string, SessionOverview>();
  private readonly dirty = new Map<string, string | undefined>();
  private readonly initial: SessionOverview[] = [];
  private offset = 0;
  private index = 0;
  private ready = false;
  private cursor: string;
  private notificationsPending = true;
  private waiter: (() => void) | undefined;
  private closed = false;

  /** 先注册监听，再固定通知起点和初始列表。afterId 仅为通知已确认水位。 */
  public constructor(
    private readonly storage: SessionRuntimeStorage,
    private readonly registry: SessionRegistry,
    afterId?: string,
  ) {
    const { changes } = storage;
    try {
      this.releases.push(
        changes.onOverview((id) => this.mark(id)),
        changes.onSessionDeleted((id) => this.mark(id)),
        changes.onEvents((events) => this.committed(events)),
      );
      const latest = readSessionNotifications(storage).cursor;
      this.cursor = afterId === undefined || BigInt(afterId) > BigInt(latest) ? latest : afterId;
      for (const row of storage.sql.statement(SUMMARY_COLUMNS).iterate()) {
        const session = this.summary(row as RuntimeRow);
        this.known.set(session.sessionId, session);
        this.initial.push(session);
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  public [Symbol.asyncIterator](): AsyncIterableIterator<SessionOverviewFrame> {
    return this;
  }

  /** 单一 HTTP 消费者按背压拉取；初始批次完成后才发送变更及通知。 */
  public async next(): Promise<IteratorResult<SessionOverviewFrame>> {
    while (!this.closed) {
      if (!this.ready) return { done: false, value: this.snapshot() };
      for (const [sessionId, invalidatedAt] of this.dirty) {
        this.dirty.delete(sessionId);
        const row = this.storage.sql.get(SUMMARY_COLUMNS + " WHERE s.session_id = ?", sessionId);
        if (!row) {
          if (this.known.delete(sessionId))
            return { done: false, value: { event: "overview.removed", data: { sessionId } } };
          continue;
        }
        const session = this.summary(row);
        const previous = this.known.get(sessionId);
        if (
          !invalidatedAt &&
          previous &&
          session.isActive === previous.isActive &&
          session.name === previous.name &&
          session.archived === previous.archived
        )
          continue;
        this.known.set(sessionId, session);
        return {
          done: false,
          value: { event: "overview.changed", data: { ...session, invalidatedAt } },
        };
      }
      if (this.notificationsPending) {
        const page = readSessionNotifications(this.storage, this.cursor);
        // 删除记录可能导致扫描水位回退，重连时按新快照重置基线。
        if (BigInt(page.cursor) < BigInt(this.cursor)) return this.return();
        this.cursor = page.cursor;
        this.notificationsPending = page.hasMore;
        return { done: false, value: { event: "notifications.page", data: page } };
      }
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
    return { done: true, value: undefined };
  }

  /** HTTP 中断时同步解除全部监听，并唤醒正在等待的 next。 */
  public return(): Promise<IteratorResult<SessionOverviewFrame>> {
    this.close();
    return Promise.resolve({ done: true, value: undefined });
  }

  private snapshot(): SessionOverviewFrame {
    const sessions: SessionOverview[] = [];
    let bytes = 256;
    while (this.offset < this.initial.length && sessions.length < OVERVIEW_BATCH_SIZE) {
      const session = this.initial[this.offset];
      if (!session) break;
      const size = Buffer.byteLength(JSON.stringify(session)) + 1;
      if (bytes + size > BATCH_BYTES) {
        if (!sessions.length) throw new Error("Session overview exceeds frame budget.");
        break;
      }
      bytes += size;
      sessions.push(session);
      this.offset++;
    }
    this.ready = this.offset === this.initial.length;
    if (this.ready) this.initial.length = 0;
    return {
      event: "overview.snapshot",
      data: { index: this.index++, done: this.ready, notificationCursor: this.cursor, sessions },
    };
  }

  private summary(row: RuntimeRow): SessionOverview {
    const sessionId = rowText(row, "session_id");
    return {
      sessionId,
      name: rowNullableText(row, "title"),
      isActive: this.registry.isActive(sessionId),
      archived: rowInteger(row, "archived") !== 0n,
    };
  }

  /** 只合并影响导航或分支的提交；通知以数据库分页为准，绝不逐 token 入队。 */
  private committed(events: readonly SessionRuntimeEvent[]): void {
    for (const event of events) {
      switch (event.type) {
        case "run.created":
        case "run.reopened":
        case "run.failed":
        case "run.cancelled":
        case "run.interrupted":
        case "session.history_replaced":
          this.mark(event.sessionId, event.id);
          break;
        case "run.completed":
        case "question.requested":
          this.notificationsPending = true;
          this.mark(event.sessionId);
          break;
      }
    }
  }

  private mark(id: string, invalidatedAt?: string): void {
    if (this.closed) return;
    this.dirty.set(id, invalidatedAt ?? this.dirty.get(id));
    if (this.dirty.size > MAX_PENDING_SESSIONS) this.close();
    this.wake();
  }

  private wake(): void {
    this.waiter?.();
    this.waiter = undefined;
  }

  private close(): void {
    this.closed = true;
    for (const release of this.releases.splice(0)) release();
    this.wake();
  }
}

/** 概览不使用 SSE id，只有已消费的通知页才能更新通知扫描水位。 */
export function encodeOverviewFrame(frame: SessionOverviewFrame): string {
  const { event, data } = sessionOverviewFrameSchema.parse(frame);
  return "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n";
}

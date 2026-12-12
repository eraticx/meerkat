import { getRunDraft, inspectSessionEntryPage, watchRuntimeEvents } from "@meerkat/local-client";
import type {
  PiSessionEntry,
  RunHandle,
  RuntimeLiveFrame,
  SessionRuntimeEvent,
  SessionRuntimeSnapshot,
  RuntimeStreamFrame,
} from "@meerkat/protocol";
import type { SessionDisplayFrame } from "@/features/session/state/session-display-frame";
import { RuntimeResyncRequired, SessionRuntimeDraft } from "./session-runtime-draft";
import { SessionRuntimeEntries, type RuntimeEntryRead } from "./session-runtime-entries";
import {
  SessionRuntimeInvocations,
  type RuntimeInvocationRead,
} from "./session-runtime-invocations";

/** Lookup for an already-loaded immutable Session Entry matching exact `(id, parentId)` identity. */
export type KnownSessionEntryLookup = (
  id: string,
  parentId: string | null,
) => PiSessionEntry | undefined;

/**
 * Projects the durable runtime stream into Desktop frames.
 * Reconnect replaces the product view at its watermark and fully consumes the pinned draft before preview tails.
 * @param sessionId - Target Session identifier.
 * @param signal - Abort signal canceling the stream and all in-flight body/metadata reads.
 * @param getKnownEntry - Optional lookup to reuse already-loaded immutable entries and skip duplicate HTTP reads.
 */
export async function* watchSessionDisplayFrames(
  sessionId: string,
  signal: AbortSignal,
  getKnownEntry?: KnownSessionEntryLookup,
): AsyncGenerator<SessionDisplayFrame> {
  let resyncs = 0;
  while (!signal.aborted) {
    const projection = new SessionRuntimeProjection(sessionId, signal, getKnownEntry);
    try {
      for await (const batch of projectRuntimeFrames(sessionId, projection, signal)) {
        if (signal.aborted) return;
        for (const update of batch.updates) yield update;
        if (!batch.snapshot) resyncs = 0;
      }
      return;
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof RuntimeResyncRequired) || ++resyncs > 3) throw error;
      // Closing the previous iterator precedes a new no-cursor snapshot; streams never overlap.
    }
  }
}

/**
 * Holds at most one incoming frame, one body result and one metadata batch. Each pending promise has one notification handler,
 * so a slow large-body read neither pauses previews nor accumulates Promise.race listeners per token.
 */
async function* projectRuntimeFrames(
  sessionId: string,
  projection: SessionRuntimeProjection,
  signal: AbortSignal,
): AsyncGenerator<{ updates: SessionDisplayFrame[]; snapshot: boolean }> {
  const controller = new AbortController();
  const source: AsyncIterator<RuntimeStreamFrame> = watchRuntimeEvents(sessionId, {
    signal: AbortSignal.any([signal, controller.signal]),
  })[Symbol.asyncIterator]();
  let sourceRead:
    | { ok: true; result: IteratorResult<RuntimeStreamFrame> }
    | { ok: false; error: unknown }
    | undefined;
  let entryRead: RuntimeEntryRead | undefined;
  let invocationRead: RuntimeInvocationRead | undefined;
  let draftRead: SessionDisplayFrame[] | undefined;
  let failure: { error: unknown } | undefined;
  let reading = false;
  let loading = false;
  let readingInvocations = false;
  let recoveringDraft = false;
  let waiter: (() => void) | undefined;
  const wake = () => {
    const resolve = waiter;
    waiter = undefined;
    resolve?.();
  };
  try {
    while (!signal.aborted) {
      // 固定草稿续完前暂停源帧，正文与调用元数据仍可独立补齐。
      if (!recoveringDraft && !reading && sourceRead === undefined) {
        reading = true;
        void source.next().then(
          (result) => {
            sourceRead = { ok: true, result };
            reading = false;
            wake();
          },
          (error: unknown) => {
            sourceRead = { ok: false, error };
            reading = false;
            wake();
          },
        );
      }
      if (!loading && entryRead === undefined && projection.bodies.hasWork) {
        loading = true;
        void projection.bodies.readNext().then(
          (result) => {
            entryRead = result;
            loading = false;
            wake();
          },
          (error: unknown) => {
            failure = { error };
            loading = false;
            wake();
          },
        );
      }
      if (!readingInvocations && invocationRead === undefined && projection.invocations.hasWork) {
        readingInvocations = true;
        void projection.invocations.readNext().then(
          (result) => {
            invocationRead = result;
            readingInvocations = false;
            wake();
          },
          (error: unknown) => {
            failure = { error };
            readingInvocations = false;
            wake();
          },
        );
      }
      if (failure) throw failure.error;
      if (draftRead !== undefined) {
        const updates = draftRead;
        draftRead = undefined;
        recoveringDraft = false;
        yield { updates, snapshot: false };
        continue;
      }
      if (entryRead !== undefined) {
        const result = entryRead;
        entryRead = undefined;
        yield { updates: projection.loaded(result), snapshot: recoveringDraft };
        continue;
      }
      if (invocationRead !== undefined) {
        const result = invocationRead;
        invocationRead = undefined;
        yield { updates: projection.loadedInvocations(result), snapshot: recoveringDraft };
        continue;
      }
      if (sourceRead !== undefined) {
        const next = sourceRead;
        sourceRead = undefined;
        if (!next.ok) throw next.error;
        if (next.result.done) return;
        const frame = next.result.value;
        let updates: SessionDisplayFrame[];
        if (frame.event === "session_snapshot") {
          updates = projection.snapshot(frame.data);
          if (frame.data.draft) {
            recoveringDraft = true;
            void projection
              .restoreDraft(frame.data, AbortSignal.any([signal, controller.signal]))
              .then(
                (result) => {
                  draftRead = result;
                  wake();
                },
                (error: unknown) => {
                  failure = { error };
                  wake();
                },
              );
          }
        } else if (frame.event === "committed") updates = await projection.committed(frame.data);
        else if (frame.event === "preview") updates = projection.preview(frame.data);
        else if (frame.event === "live") updates = await projection.live(frame.data);
        else throw new Error("Session stream returned a Run snapshot.");
        yield { updates, snapshot: frame.event === "session_snapshot" };
        continue;
      }
      await new Promise<void>((resolve) => {
        waiter = resolve;
      });
    }
  } finally {
    controller.abort();
    projection.bodies.dispose();
    projection.invocations.dispose();
    await source.return?.();
  }
}

class SessionRuntimeProjection {
  public readonly bodies: SessionRuntimeEntries;
  public readonly invocations: SessionRuntimeInvocations;
  private readonly draft = new SessionRuntimeDraft();
  private readonly entries = new Set<string>();
  private baseline = "0";
  private cursor = "0";
  private controlMark = "0";
  private stateMark = "0";
  private run: RunHandle | null = null;

  public constructor(
    private readonly sessionId: string,
    signal: AbortSignal,
    private readonly getKnownEntry?: KnownSessionEntryLookup,
  ) {
    this.bodies = new SessionRuntimeEntries(sessionId, signal);
    this.invocations = new SessionRuntimeInvocations(sessionId, signal);
  }

  /** 先交付当前历史与控制水位；生成中草稿通过 restoreDraft 独立补齐。 */
  public snapshot(snapshot: SessionRuntimeSnapshot): SessionDisplayFrame[] {
    if (!snapshot.product) throw new Error("Runtime snapshot omitted product state.");
    const product = snapshot.product;
    const page = inspectSessionEntryPage(this.sessionId, product);
    this.baseline = snapshot.latestRecordId ?? "0";
    this.cursor = this.baseline;
    this.controlMark = this.baseline;
    this.stateMark = this.baseline;
    this.run = snapshot.activeRun;
    this.entries.clear();
    this.bodies.reset();
    this.invocations.reset();
    if (snapshot.activeRun) this.invocations.recover(snapshot.activeRun.id);
    for (const entry of page.entries.values()) this.invocations.observe(entry);
    for (const id of page.entries.keys()) this.entries.add(id);
    // Resolve recent references first while text/control delivery proceeds independently.
    for (const reference of [...page.references].reverse()) {
      const known = this.getKnownEntry?.(reference.id, reference.parentId);
      if (known) {
        this.entries.add(known.id);
        this.invocations.observe(known);
      } else {
        this.bodies.enqueue(reference.id, reference);
      }
    }
    this.draft.finish();
    return [
      { event: "snapshot", data: { ...product, streamingMessage: null } },
      this.bodyQueue(),
      this.control(),
    ];
  }

  /** 续完快照固定范围后才合并预览；取消或范围变化由调用方重同步。 */
  public async restoreDraft(
    snapshot: SessionRuntimeSnapshot,
    signal: AbortSignal,
  ): Promise<SessionDisplayFrame[]> {
    const product = snapshot.product;
    if (!product) throw new Error("Runtime snapshot omitted product state.");
    const initial = snapshot.draft;
    if (initial) {
      this.draft.open(
        initial.runId,
        initial.responseKey,
        product.session.model?.provider ?? "",
        product.session.model?.modelId ?? "",
        Date.now(),
      );
      let page = initial;
      const seen = new Set<string>();
      while (true) {
        if (
          page.responseKey !== initial.responseKey ||
          page.latestEventSeq !== initial.latestEventSeq
        )
          throw new RuntimeResyncRequired("Pinned draft scope changed.");
        for (const delta of page.deltas) this.draft.accept(delta);
        if (page.nextCursor === null) break;
        if (seen.has(page.nextCursor)) throw new RuntimeResyncRequired("Draft cursor repeated.");
        seen.add(page.nextCursor);
        const next = await getRunDraft(this.sessionId, initial.runId, {
          cursor: page.nextCursor,
          signal,
        });
        if (!next) throw new RuntimeResyncRequired("Pinned draft disappeared.");
        page = next;
      }
      for (const preview of snapshot.previews) this.draft.accept(preview);
    }
    return [{ event: "runtime_draft", data: this.draft.current }];
  }

  public preview(preview: Parameters<SessionRuntimeDraft["accept"]>[0]): SessionDisplayFrame[] {
    return this.draft.accept(preview) ? [{ event: "runtime_draft", data: this.draft.current }] : [];
  }

  /** Durable deltas advance the cursor even when their entire range was already shown as a preview. */
  public async committed(event: SessionRuntimeEvent): Promise<SessionDisplayFrame[]> {
    if (BigInt(event.id) <= BigInt(this.baseline)) return [];
    if (BigInt(event.id) <= BigInt(this.cursor)) return [];
    const frames: SessionDisplayFrame[] = [];
    if (event.toolInvocationId) this.invocations.enqueue(event.toolInvocationId, event.id);
    if (
      event.type === "tool.created" ||
      event.type === "tool.input_committed" ||
      event.type === "tool.result_committed"
    ) {
      if (!this.entries.has(event.data.entryId)) {
        this.bodies.enqueue(event.data.entryId);
        frames.push(this.bodyQueue());
      }
    }
    if (event.type === "model.request_started") {
      this.draft.open(
        requireRunId(event),
        event.id,
        event.data.provider,
        event.data.modelId,
        Date.parse(event.createdAt),
      );
      frames.push({ event: "runtime_draft", data: this.draft.current });
    } else if (event.type === "model.text_delta" || event.type === "model.reasoning_delta") {
      frames.push(
        ...this.preview({
          sessionId: this.sessionId,
          runId: requireRunId(event),
          type: event.type,
          data: event.data,
        }),
      );
    } else if (event.type === "message.committed") {
      if (!this.entries.has(event.data.entryId)) {
        this.bodies.enqueue(event.data.entryId, undefined, event.data.responseKey ?? undefined);
        frames.push(this.bodyQueue());
      }
      if (
        this.entries.has(event.data.entryId) &&
        event.data.responseKey &&
        this.draft.finish(event.data.responseKey)
      )
        frames.push({ event: "runtime_draft", data: null });
    } else if (event.type === "model.output_discarded" || event.type === "model.request_finished") {
      const pendingBody =
        event.type === "model.request_finished" &&
        event.data.entryId &&
        this.bodies.has(event.data.entryId);
      if (!pendingBody && this.draft.finish(event.data.responseKey))
        frames.push({ event: "runtime_draft", data: null });
    } else if (
      event.type === "session.settings_changed" ||
      event.type === "session.history_replaced"
    ) {
      throw new RuntimeResyncRequired("Branch projection changed.");
    }
    if (BigInt(event.id) > BigInt(this.controlMark)) {
      if (event.type === "run.created" || event.type === "run.reopened") {
        this.controlMark = event.id;
        this.run = { id: requireRunId(event), sessionId: this.sessionId, status: "pending" };
      } else if (event.type === "run.status_changed") {
        this.controlMark = event.id;
        this.run = {
          id: requireRunId(event),
          sessionId: this.sessionId,
          status: event.data.status,
        };
      } else if (
        ["run.completed", "run.failed", "run.cancelled", "run.interrupted"].includes(event.type) &&
        this.run?.id === event.runId
      ) {
        this.controlMark = event.id;
        this.run = null;
        if (!this.bodies.hasResponse && this.draft.finish())
          frames.push({ event: "runtime_draft", data: null });
      }
    }
    this.cursor = event.id;
    frames.push(this.control());
    return frames;
  }

  /** Product/UI/Pi progress never acknowledges a persistent cursor; stale control frames are discarded. */
  public async live(live: RuntimeLiveFrame): Promise<SessionDisplayFrame[]> {
    // 观测统计独立于会话控制水位，迟到补发也不能覆盖正文或运行状态。
    if (live.frame.event === "performance") return [live.frame];
    const at = BigInt(live.atRecordId ?? "0");
    if (at < BigInt(this.baseline)) return [];
    const frame = live.frame;
    if (frame.event === "entry_reference") {
      if (this.entries.has(frame.data.id)) return [];
      this.bodies.enqueue(frame.data.id, frame.data);
      return [this.bodyQueue()];
    }
    if (frame.event === "state") {
      if (at < BigInt(this.stateMark)) return [];
      this.stateMark = live.atRecordId ?? "0";
      if (at >= BigInt(this.controlMark)) {
        this.controlMark = live.atRecordId ?? "0";
        this.run = frame.data.activeRun ?? null;
      }
      return [frame, this.control()];
    }
    // 队列随产品状态更新，持久 Run 状态可以先于较早入队的实时帧到达。
    if (frame.event === "queue") return at < BigInt(this.stateMark) ? [] : [frame];
    if (at < BigInt(this.controlMark)) return [];
    if (frame.event === "tool_progress") {
      if (at < BigInt(this.cursor)) return [];
      if (!live.messageId || !live.toolInvocationId)
        throw new Error("Tool progress omitted its durable identity.");
      if (!this.invocations.acceptsProgress(live.toolInvocationId, live.atRecordId ?? "0"))
        return [];
      this.invocations.enqueue(live.toolInvocationId, live.atRecordId ?? "0");
      return [
        {
          event: "runtime_tool",
          data: {
            messageId: live.messageId,
            invocationId: live.toolInvocationId,
            atRecordId: live.atRecordId ?? "0",
            event: frame.data,
          },
        },
      ];
    }
    if (frame.event === "pi") {
      if (at < BigInt(this.cursor)) return [];
      if (frame.data.type === "message_start" && frame.data.message.role === "assistant") {
        this.draft.template(frame.data.message);
        return [{ event: "runtime_draft", data: this.draft.current }];
      }
      // Durable state owns completion; an early Pi settled frame must not clear a still-loading final body.
      if (frame.data.type === "agent_settled") return [];
    }
    return [frame];
  }

  /** Body arrival updates display only; its old announcement cannot advance persistent or control watermarks. */
  public loaded(result: RuntimeEntryRead): SessionDisplayFrame[] {
    const entry = this.bodies.accept(result);
    if (!entry) return [];
    this.invocations.observe(entry);
    const frames: SessionDisplayFrame[] = [];
    if (!this.entries.has(entry.id)) {
      this.entries.add(entry.id);
      frames.push({ event: "runtime_entry", data: entry });
    }
    frames.push(this.bodyQueue());
    if (result.job.responseKey && this.draft.finish(result.job.responseKey))
      frames.push({ event: "runtime_draft", data: null });
    return frames;
  }

  /** Metadata updates carry their own watermark and never advance the stream's delivered cursor. */
  public loadedInvocations(result: RuntimeInvocationRead): SessionDisplayFrame[] {
    const batch = this.invocations.accept(result);
    if (!batch) return [];
    for (const binding of batch.bindings) {
      if (!this.entries.has(binding.inputEntryId)) this.bodies.enqueue(binding.inputEntryId);
      if (binding.resultEntryId && !this.entries.has(binding.resultEntryId))
        this.bodies.enqueue(binding.resultEntryId);
    }
    return [{ event: "runtime_invocations", data: batch }, this.bodyQueue()];
  }

  private bodyQueue(): SessionDisplayFrame {
    return { event: "runtime_body_queue", data: this.bodies.pendingIds };
  }

  private control(): SessionDisplayFrame {
    return { event: "runtime_control", data: { recordId: this.cursor, run: this.run } };
  }
}

function requireRunId(event: SessionRuntimeEvent): string {
  if (event.runId === null) throw new Error("Run event omitted its identity.");
  return event.runId;
}

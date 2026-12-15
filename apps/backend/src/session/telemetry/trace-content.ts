import { piCustomRecordType } from "../../storage/run-event-type.js";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  attachmentIdFromText,
  QUOTED_USER_ENTRY_TYPE,
  quotedMessageSummary,
  quotedUserEntryDataSchema,
  type SessionTrace,
  type TraceAttributes,
  type TraceContent,
} from "@meerkat/protocol";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import { rowText } from "../runtime/runtime-sql.js";
import {
  nativeBodyMetadataColumns,
  readBoundedNativeBodies,
} from "../history/native-body-reader.js";
import { traceContentPreview } from "./trace-content-preview.js";

/** Request-scoped diagnostic reader; resolves explicit references without creating a Pi Session. */
export class TraceContentReader {
  private readonly entries = new Map<string, SessionEntry | null>();
  private readonly quotes = new Map<string, string | null>();

  public constructor(
    private readonly storage: SessionRuntimeStorage,
    private readonly sessionId: string,
  ) {}

  /** Reads one model Entry or exact invocation identity; missing links never trigger a history scan. */
  public content(attributes: TraceAttributes): TraceContent {
    return this.storage.readView(() => this.readContent(attributes));
  }

  private readContent(attributes: TraceAttributes): TraceContent {
    const entryId = attributes["pi.entry.id"];
    if (typeof entryId === "string") {
      const entry = this.entry(entryId);
      return entry?.type === "message" && "content" in entry.message
        ? { output: traceContentPreview(entry.message.content) }
        : { output: "内容已不可用，可能已随消息替换删除。" };
    }
    const callId = attributes["pi.tool.call_id"];
    const messageId = attributes["pi.assistant_entry.id"];
    if (typeof callId !== "string" || typeof messageId !== "string") return {};
    const row = this.storage.sql.get(
      `SELECT id FROM tool_invocation WHERE session_id = ? AND event_id = (
        SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?
      ) AND tool_call_id = ?`,
      this.sessionId,
      this.sessionId,
      messageId,
      callId,
    );
    if (row) {
      const detail = this.storage.queries.invocationDetail(this.sessionId, rowText(row, "id"));
      const result = detail.result;
      return {
        input: traceContentPreview(detail.input),
        ...(result !== null
          ? {
              output: traceContentPreview(
                result && typeof result === "object" && "content" in result
                  ? result["content"]
                  : result,
              ),
            }
          : {}),
      };
    }
    const assistant = this.entry(messageId);
    const call =
      assistant?.type === "message" && assistant.message.role === "assistant"
        ? assistant.message.content.find(
            (block) => block.type === "toolCall" && block.id === callId,
          )
        : undefined;
    return call?.type === "toolCall"
      ? { input: traceContentPreview(call.arguments) }
      : { output: "内容已不可用，可能已随消息替换删除。" };
  }

  /** Reads only a linked user Entry and its quote marker; absent references leave the preview absent. */
  public userInputPreview(trace: SessionTrace): string | null {
    return this.storage.readView(() => this.readUserInputPreview(trace));
  }

  private readUserInputPreview(trace: SessionTrace): string | null {
    const root = trace.spans.find((span) => span.spanId === trace.rootSpanId);
    if (!root) return null;
    let entryId = trace.operation === "prompt" ? root.attributes["pi.entry.id"] : undefined;
    if (trace.operation === "continue") {
      const requestId = root.events.find((event) => event.name === "session.continuation")
        ?.attributes["requestEntryId"];
      entryId = typeof requestId === "string" ? this.nearestUser(requestId) : undefined;
    }
    const entry = typeof entryId === "string" ? this.entry(entryId) : null;
    if (entry?.type !== "message" || entry.message.role !== "user") return null;
    const content = this.quote(entry.id) ?? entry.message.content;
    const text = (
      typeof content === "string"
        ? content
        : content
            .flatMap((block) =>
              block.type === "text" && !attachmentIdFromText(block.text) ? [block.text] : [],
            )
            .join(" ")
    )
      .replace(/\s+/gu, " ")
      .trim();
    return text ? (text.length > 180 ? `${text.slice(0, 180).trimEnd()}…` : text) : null;
  }

  private entry(id: string): SessionEntry | null {
    if (!this.entries.has(id))
      this.entries.set(id, this.storage.entriesById(this.sessionId, [id]).get(id) ?? null);
    return this.entries.get(id) ?? null;
  }

  private quote(id: string): string | null {
    if (!this.quotes.has(id)) {
      const rows = this.storage.sql
        .statement(
          `SELECT ${nativeBodyMetadataColumns()} FROM run_event
        WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.parent_entry_id = ?
          AND run_event.type = ?
        ORDER BY id LIMIT 2`,
        )
        .all(this.sessionId, id, piCustomRecordType("custom", QUOTED_USER_ENTRY_TYPE)) as Array<
        Record<string, unknown>
      >;
      const entry =
        rows.length === 1
          ? [...readBoundedNativeBodies(this.storage, this.sessionId, rows)][0]
          : undefined;
      const quote = quotedUserEntryDataSchema.safeParse(
        entry?.type === "custom" ? entry.data : undefined,
      );
      this.quotes.set(
        id,
        quote.success && quote.data.targetEntryId === id
          ? quotedMessageSummary(quote.data) || null
          : null,
      );
    }
    return this.quotes.get(id) ?? null;
  }

  private nearestUser(entryId: string): string | undefined {
    const row = this.storage.sql.get(
      `WITH RECURSIVE ancestry(entry_id, parent_id, is_user) AS (
      SELECT run_event.entry_id, run_event.parent_entry_id,
        run_event.type = 'pi.message' AND json_extract(data_json, '$.message.role') = 'user'
      FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?
      UNION ALL
      SELECT body.entry_id, body.parent_entry_id,
        body.type = 'pi.message' AND json_extract(body.data_json, '$.message.role') = 'user'
      FROM run_event AS body JOIN ancestry ON body.entry_id = ancestry.parent_id
      WHERE body.session_id = ? AND body.entry_id IS NOT NULL AND ancestry.is_user IS NOT 1
    ) SELECT entry_id FROM ancestry WHERE is_user = 1 LIMIT 1`,
      this.sessionId,
      entryId,
      this.sessionId,
    );
    return row ? rowText(row, "entry_id") : undefined;
  }
}

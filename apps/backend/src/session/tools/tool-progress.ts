import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ToolProgress } from "@meerkat/protocol";

export type ToolProgressEvent = Extract<
  AgentSessionEvent,
  { type: "tool_execution_start" | "tool_execution_update" }
>;
const PREVIEW_BYTE_LIMIT = 16 * 1024;
const PREVIEW_NODE_LIMIT = 1024;
const PREVIEW_DEPTH_LIMIT = 16;
type PreviewValue = Exclude<ToolProgress["partialResult"], undefined>;

/**
 * Copies a bounded transient preview before wire validation, without serializing canonical arguments.
 * Oversized, cyclic or non-JSON previews are omitted as a whole; committed bodies remain authoritative.
 */
export function projectToolProgress(event: ToolProgressEvent): ToolProgress {
  const partialResult =
    event.type === "tool_execution_update" ? copyPreview(event.partialResult) : undefined;
  return {
    type: event.type,
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    ...(event.parentToolCallId ? { parentToolCallId: event.parentToolCallId } : {}),
    ...(partialResult === undefined ? {} : { partialResult }),
  };
}

/** Stops traversing as soon as a bound is reached; no full Object.entries/stringify of an oversized object. */
function copyPreview(value: unknown): ToolProgress["partialResult"] {
  let bytes = PREVIEW_BYTE_LIMIT;
  let nodes = PREVIEW_NODE_LIMIT;
  const overflow = new Error("Tool preview exceeds its bounds.");
  const spend = (size: number) => {
    bytes -= size;
    if (bytes < 0) throw overflow;
  };
  const string = (text: string) => {
    if (text.length > bytes) throw overflow;
    spend(Buffer.byteLength(JSON.stringify(text)));
    return text;
  };
  const visit = (input: unknown, depth: number): PreviewValue => {
    if (--nodes < 0 || depth > PREVIEW_DEPTH_LIMIT) throw overflow;
    if (typeof input === "string") return string(input);
    if (input === null || typeof input === "boolean" || typeof input === "number") {
      if (typeof input === "number" && !Number.isFinite(input)) throw overflow;
      spend(Buffer.byteLength(JSON.stringify(input)));
      return input;
    }
    if (!input || typeof input !== "object") throw overflow;
    spend(2);
    if (Array.isArray(input)) {
      const result: PreviewValue[] = [];
      for (const item of input) {
        spend(1);
        result.push(visit(item, depth + 1));
      }
      return result;
    }
    const record = input as Record<string, unknown>;
    const mediaType = record["mimeType"] ?? record["mediaType"];
    if (
      typeof record["data"] === "string" &&
      typeof mediaType === "string" &&
      mediaType.startsWith("image/")
    ) {
      spend(46);
      return { type: "text", text: "[Image pending]" };
    }
    if (![Object.prototype, null].includes(Object.getPrototypeOf(input) as object | null))
      throw overflow;
    const result: Record<string, PreviewValue> = {};
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue;
      spend(2);
      string(key);
      const item = record[key];
      if (item === undefined) continue;
      Object.defineProperty(result, key, {
        value: visit(item, depth + 1),
        enumerable: true,
      });
    }
    return result;
  };
  try {
    return visit(value, 0);
  } catch {
    return undefined;
  }
}

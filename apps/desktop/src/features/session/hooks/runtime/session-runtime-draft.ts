import type { PiAssistantMessage, StreamPreview } from "@meerkat/protocol";

type TextBlock = Extract<PiAssistantMessage["content"][number], { type: "text" | "thinking" }>;

/** A missing range requires a fresh authoritative snapshot, never padding or guessed text. */
export class RuntimeResyncRequired extends Error {}

/**
 * Owns one response's display text and UTF-16 offsets; committed/preview overlap adds no duplicate text.
 * Only a saved request boundary or pinned draft can open a response. Unknown/closed previews are ignored.
 */
export class SessionRuntimeDraft {
  private response: { runId: string; key: string } | null = null;
  private readonly blocks = new Map<number, { end: number; block: TextBlock }>();
  private message: PiAssistantMessage | null = null;

  public get current(): PiAssistantMessage | null {
    return this.message;
  }

  /** Starts an explicit response with display-only metadata until Pi's live start/final body supplies it. */
  public open(
    runId: string,
    key: string,
    provider: string,
    model: string,
    timestamp: number,
  ): void {
    this.response = { runId, key };
    this.blocks.clear();
    this.message = {
      role: "assistant",
      api: "",
      provider,
      model,
      timestamp,
      content: [],
      stopReason: "pending",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
  }

  /** Updates Pi metadata without reopening a finished response or replacing position-merged text. */
  public template(message: PiAssistantMessage): void {
    if (this.response && this.message) this.message = { ...message, content: this.message.content };
  }

  /** Returns true only when new display text was added; overlaps are trimmed using JS string offsets. */
  public accept(preview: StreamPreview): boolean {
    if (
      !this.response ||
      !this.message ||
      preview.runId !== this.response.runId ||
      preview.data.responseKey !== this.response.key
    )
      return false;
    const { contentIndex, startOffset, endOffset, delta } = preview.data;
    const previous = this.blocks.get(contentIndex);
    const expected = previous?.end ?? 0;
    const type = preview.type === "model.text_delta" ? "text" : "thinking";
    if (previous && previous.block.type !== type)
      throw new RuntimeResyncRequired("Content kind changed.");
    if (endOffset <= expected) return false;
    if (startOffset > expected) throw new RuntimeResyncRequired("Draft has a missing range.");
    const text = delta.slice(expected - startOffset);
    const block: TextBlock =
      type === "text"
        ? { type, text: `${previous?.block.type === "text" ? previous.block.text : ""}${text}` }
        : {
            type,
            thinking: `${previous?.block.type === "thinking" ? previous.block.thinking : ""}${text}`,
          };
    this.blocks.set(contentIndex, { end: endOffset, block });
    // Tool content indices may leave gaps; the presentation array must remain dense and ordered.
    this.message = {
      ...this.message,
      content: [...this.blocks].sort(([a], [b]) => a - b).map(([, value]) => value.block),
    };
    return true;
  }

  /** Closes only the matching response; a late completion cannot discard a newer request's draft. */
  public finish(key?: string): boolean {
    if (!this.response || (key !== undefined && key !== this.response.key)) return false;
    this.response = null;
    this.message = null;
    this.blocks.clear();
    return true;
  }
}

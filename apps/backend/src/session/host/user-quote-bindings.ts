import {
  attachmentIdFromText,
  QUOTED_USER_ENTRY_TYPE,
  type QuotedUserMessage,
} from "@meerkat/protocol";
import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";

interface PendingQuote {
  readonly message: string;
  readonly quoted?: QuotedUserMessage;
}

/** Attaches durable display metadata only after Pi has actually appended its user Entry. */
export class UserQuoteBindings {
  private readonly pending: PendingQuote[] = [];

  public constructor(
    private readonly takeQueuedQuote: (message: object) => QuotedUserMessage | null | undefined,
  ) {}

  /** Registers one ordinary prompt and returns an idempotent cleanup callback. */
  public add(message: string, quoted?: QuotedUserMessage): () => void {
    const binding = quoted ? { message, quoted } : { message };
    this.pending.push(binding);
    return () => {
      const index = this.pending.indexOf(binding);
      if (index >= 0) this.pending.splice(index, 1);
    };
  }

  /** Persists a quote on the committed User Entry, using message identity for queued inputs. */
  public accept(entry: SessionEntry, manager: SessionManager): void {
    if (entry.type !== "message" || entry.message.role !== "user") return;
    let quoted = this.takeQueuedQuote(entry.message);
    if (quoted === undefined) {
      const content = entry.message.content;
      const text =
        typeof content === "string"
          ? content
          : content
              .flatMap((block) =>
                block.type === "text" && !attachmentIdFromText(block.text) ? [block.text] : [],
              )
              .join("");
      const index = this.pending.findIndex(
        ({ message }) =>
          message === text || (message.length > 0 && text.startsWith(`${message}\n\n`)),
      );
      if (index < 0) return;
      const [binding] = this.pending.splice(index, 1);
      quoted = binding?.quoted;
    }
    if (quoted) {
      manager.appendCustomEntry(QUOTED_USER_ENTRY_TYPE, {
        version: 1,
        targetEntryId: entry.id,
        ...quoted,
      });
    }
  }

  public cancelAll(): void {
    this.pending.length = 0;
  }
}

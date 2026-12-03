import {
  attachmentIdFromText,
  QUOTED_USER_ENTRY_TYPE,
  type QuotedUserMessage,
} from "@meerkat/protocol";
import type { SessionEntry, SessionManager, AgentSession } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { UserEntryBindings } from "./user-entry-bindings.js";
import { isPlanInvocation } from "../planning/planning.js";
import { SessionBusyError } from "../errors.js";

interface PendingQuote {
  readonly message: string;
  readonly quoted?: QuotedUserMessage;
}

/** Attaches durable display metadata only after Pi has actually appended its user Entry. */
export class UserQuoteBindings {
  private readonly pending: PendingQuote[] = [];

  public constructor(
    private readonly session: () => AgentSession,
    private readonly entries: UserEntryBindings,
  ) {}

  /** Registers one prompt or queued message; cancellation leaves no orphan custom Entry. */
  public add(message: string, quoted?: QuotedUserMessage): () => void {
    const binding = quoted ? { message, quoted } : { message };
    this.pending.push(binding);
    return () => {
      const index = this.pending.indexOf(binding);
      if (index >= 0) this.pending.splice(index, 1);
    };
  }

  /** Persists a target-ID-bound marker next to the matching user Entry on its Pi branch. */
  public accept(entry: SessionEntry, manager: SessionManager): void {
    if (entry.type !== "message" || entry.message.role !== "user") return;
    const content = entry.message.content;
    const text =
      typeof content === "string"
        ? content
        : content
            .flatMap((block) =>
              block.type === "text" && !attachmentIdFromText(block.text) ? [block.text] : [],
            )
            .join("");
    const index = this.pending.findIndex(({ message }) => message === text);
    if (index < 0) return;
    const [binding] = this.pending.splice(index, 1);
    if (binding?.quoted) {
      manager.appendCustomEntry(QUOTED_USER_ENTRY_TYPE, {
        version: 1,
        targetEntryId: entry.id,
        ...binding.quoted,
      });
    }
  }

  /** 排队输入并在拒绝时释放引用和附件绑定；/plan 模式切换必须等待当前任务结束。 */
  public async queue(
    mode: "steer" | "follow-up",
    text: string,
    images: ImageContent[],
    onAppended?: (entryId: string) => void,
    quoted?: QuotedUserMessage,
  ): Promise<"queued" | "handled"> {
    if (isPlanInvocation(quoted?.body ?? text)) throw new SessionBusyError();
    const cancelImages = onAppended ? this.entries.add(images, onAppended) : null;
    const cancelQuote = this.add(text, quoted);
    try {
      const disposition =
        mode === "steer"
          ? await this.session().steer(text, images)
          : await this.session().followUp(text, images);
      if (disposition === "handled") {
        cancelImages?.();
        cancelQuote();
      }
      return disposition;
    } catch (error) {
      cancelImages?.();
      cancelQuote();
      throw error;
    }
  }

  public cancelAll(): void {
    this.pending.length = 0;
  }
}

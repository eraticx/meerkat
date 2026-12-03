import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent, SessionEntry } from "@earendil-works/pi-coding-agent";

interface PendingBinding {
  readonly images: readonly ImageContent[];
  readonly onAppended: (entryId: string) => void;
}

/** Tracks process-local attachment bindings until Pi appends their queued user Entry. */
export class UserEntryBindings {
  private readonly pending: PendingBinding[] = [];
  private awaiting = new WeakMap<object, PendingBinding>();

  /** Registers one binding and returns an idempotent cancellation callback. */
  public add(images: readonly ImageContent[], onAppended: (entryId: string) => void): () => void {
    const binding = { images, onAppended };
    this.pending.push(binding);
    return () => this.cancel(binding);
  }

  /** Associates the exact public event message with its pending binding before Pi appends it. */
  public accept(message: Extract<AgentSessionEvent, { type: "message_end" }>["message"]): void {
    if (message.role !== "user" || !Array.isArray(message.content)) return;
    const images = message.content.filter((block) => block.type === "image");
    const index = this.pending.findIndex((binding) => sameImages(binding.images, images));
    if (index < 0) return;
    const [binding] = this.pending.splice(index, 1);
    if (!binding) return;
    this.awaiting.set(message, binding);
  }

  /** Resolves only the exact committed Entry; failure propagates to the Host persistence fence. */
  public committed(entry: SessionEntry): void {
    if (entry.type !== "message" || entry.message.role !== "user") return;
    const binding = this.awaiting.get(entry.message);
    this.awaiting.delete(entry.message);
    binding?.onAppended(entry.id);
  }

  /** Cancels every unresolved binding when the owning Session is aborted or replaced. */
  public cancelAll(): void {
    this.pending.length = 0;
    this.awaiting = new WeakMap();
  }

  private cancel(binding: PendingBinding): void {
    const index = this.pending.indexOf(binding);
    if (index < 0) return;
    this.pending.splice(index, 1);
  }
}

function sameImages(left: readonly ImageContent[], right: readonly ImageContent[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (image, index) =>
        image.data === right[index]?.data && image.mimeType === right[index]?.mimeType,
    )
  );
}

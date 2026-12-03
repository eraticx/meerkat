import type { InlineExtension } from "@earendil-works/pi-coding-agent";

const DIMENSION_HINT =
  /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+\.\d{2} to map to original image\.\]$/;
const CONVERSION_HINT = /^\[Image converted from [^\s\]]+ to image\/(?:png|jpeg|gif|webp)\.\]$/;

/** Removes only recognized preprocessing notes after the recorded original text; omission errors remain. */
function withoutImageHints(text: string, original: string): string {
  const prefix = `${original}\n\n`;
  if (!text.startsWith(prefix)) return text;
  const appended = text.slice(prefix.length).split("\n");
  const remaining = appended.filter(
    (line) => !DIMENSION_HINT.test(line) && !CONVERSION_HINT.test(line),
  );
  if (remaining.length === appended.length) return text;
  return remaining.length ? `${prefix}${remaining.join("\n")}` : original;
}

/**
 * Replaces finalized user text through Pi's public extension hook, preserving processed images.
 * @param queuedTextFor - Reads pre-normalization text by exact queued message identity; undefined otherwise.
 * @returns A runtime-local extension; existing history and other message roles are left untouched.
 */
export function createUserImageMessageExtension(
  queuedTextFor: (message: object) => string | undefined,
): InlineExtension {
  return {
    name: "meerkat-user-image-messages",
    hidden: true,
    factory: (pi) => {
      let startingText: string | undefined;
      pi.on("before_agent_start", (event) => {
        // This event follows input/template expansion and precedes native image preprocessing.
        startingText =
          event.messageType === "user" && event.images?.length ? event.prompt : undefined;
      });
      pi.on("message_end", ({ message }) => {
        if (message.role !== "user") return;
        const original = queuedTextFor(message) ?? startingText;
        startingText = undefined;
        if (original === undefined || typeof message.content === "string") return;
        const first = message.content[0];
        if (first?.type !== "text") return;
        const text = withoutImageHints(first.text, original);
        if (text === first.text) return;
        return {
          message: {
            ...message,
            content: [{ ...first, text }, ...message.content.slice(1)],
          },
        };
      });
      pi.on("agent_settled", () => {
        startingText = undefined;
      });
    },
  };
}

import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import type { Message } from "@earendil-works/pi-ai";
import {
  ATTACHMENT_ENTRY_TYPE,
  attachmentIdFromText,
  attachmentManifestSchema,
  attachmentPlaceholder,
  piJsonValueSchema,
  TOOL_RESULT_ENTRY_TYPE,
  type StoredAttachment,
} from "@meerkat/protocol";
import type { ToolResultMaterial } from "@meerkat/tool-execution";

import type { AttachmentService } from "../../attachment/service.js";
import { batchSessionAppends } from "../history/append-observer.js";
import { runtimeEntries, sessionEntries } from "../history/session-history.js";

/**
 * Keeps Pi's native message roles/tree while storing images in immutable files.
 * A custom Entry immediately before its message carries portable attachment metadata.
 * Tool details must remain JSON-safe after image bytes are replaced with attachment references.
 */
export class SessionAttachmentStorage {
  private readonly known = new Map<string, StoredAttachment>();

  public constructor(
    private readonly manager: SessionManager,
    private readonly files: AttachmentService,
    private readonly appendUser?: (message: Message, append: () => string) => string,
    private readonly userAttachmentIds?: (message: Message) => readonly string[],
  ) {
    for (const entry of runtimeEntries(manager)) this.remember(entry);
    const append = manager.appendMessage.bind(manager);
    // Decorate Pi's public append boundary; the outer capture owns the SQLite commit.
    manager.appendMessage = (message) => {
      if (
        (message.role === "user" || message.role === "toolResult") &&
        Array.isArray(message.content)
      ) {
        const inputIds = message.role === "user" ? (this.userAttachmentIds?.(message) ?? []) : [];
        const captured = this.captureContent(message.content, inputIds);
        const refs = new Map(captured.attachments.map((ref) => [ref.id, ref]));
        if (message.role === "user")
          for (const id of inputIds)
            refs.set(id, this.files.getStoredAttachment(id, this.manager.getSessionId()));
        if (message.role === "toolResult" && message.details !== undefined)
          message.details = piJsonValueSchema.parse(this.sanitizeDetails(message.details, refs));
        if (refs.size) {
          this.appendManifest([...refs.values()]);
          // The Agent and SessionManager share this message; remove bytes after finalization.
          message.content = captured.content;
        }
      }
      return message.role === "user" && this.appendUser
        ? this.appendUser(message, () => append(message))
        : append(message);
    };
    const appendCustom = manager.appendCustomMessageEntry.bind(manager);
    manager.appendCustomMessageEntry = (customType, content, display, details) => {
      const captured = this.captureContent(
        typeof content === "string" ? [{ type: "text", text: content }] : content,
      );
      const refs = new Map(captured.attachments.map((ref) => [ref.id, ref]));
      const safeDetails = this.sanitizeDetails(details, refs);
      if (refs.size) this.appendManifest([...refs.values()]);
      return appendCustom(
        customType,
        typeof content === "string" ? content : captured.content,
        display,
        safeDetails,
      );
    };
  }

  private appendManifest(refs: StoredAttachment[]): void {
    const id = this.manager.appendCustomEntry(ATTACHMENT_ENTRY_TYPE, { attachments: refs });
    const manifest = this.manager.getEntry(id);
    if (!manifest) throw new Error("Pi attachment manifest was not appended.");
    this.remember(manifest);
    // 清单只描述消息中的文件；文件生命周期由整个会话持有。
  }

  /** Rebuilds indexes after a committed cut; called outside active native append boundaries. */
  public reset(): void {
    this.known.clear();
    for (const entry of runtimeEntries(this.manager)) this.remember(entry);
  }

  /** 打开会话后从消息清单恢复文件元数据，不重建 Entry 级持有关系。 */
  public reconcileFiles(): void {
    for (const entry of sessionEntries(this.manager)) {
      const refs = this.remember(entry);
      for (const ref of refs) this.files.restoreAttachment(ref, this.manager.getSessionId());
    }
  }

  /** Adds image bytes only to the ephemeral model input; missing files reject the model request. */
  public bindAgent(agent: Agent): void {
    const convert = agent.convertToLlm;
    agent.convertToLlm = async (messages) =>
      convert(await Promise.all(messages.map((message) => this.hydrateMessage(message))));
  }

  /** Captures tool images before Pi appends the result, preserving non-image result semantics. */
  public captureToolResult(result: ToolResultMaterial): ToolResultMaterial {
    const captured = this.captureContent(result.content);
    const refs = new Map(captured.attachments.map((ref) => [ref.id, ref]));
    const details = this.sanitizeDetails(result.details, refs);
    for (const ref of refs.values()) {
      this.known.set(ref.id, ref);
    }
    return { ...result, content: captured.content, details };
  }

  /** Commits the child's canonical result and formal attachment manifest in one append transaction. */
  public appendChildResult(identity: object, result: ToolResultMaterial): void {
    const captured = this.captureContent(result.content);
    const refs = new Map(captured.attachments.map((ref) => [ref.id, ref]));
    const details = this.sanitizeDetails(result.details, refs);
    // Optional Pi fields are omitted on the wire, rather than becoming invalid JSON values.
    const safe: unknown = JSON.parse(
      JSON.stringify({ ...result, content: captured.content, details }),
    );
    const value = piJsonValueSchema.parse(safe);
    batchSessionAppends(this.manager, () => {
      if (refs.size) this.appendManifest([...refs.values()]);
      this.manager.appendCustomEntry(TOOL_RESULT_ENTRY_TYPE, { ...identity, result: value });
    });
  }

  /** Loads existing attachment references for an edited user prompt. */
  public async loadImages(ids: readonly string[]): Promise<ImageContent[]> {
    return Promise.all(
      ids.map(async (id) => {
        const image = await this.files.loadAttachment(id, undefined, this.manager.getSessionId());
        return { type: "image", data: image.data.toString("base64"), mimeType: image.mediaType };
      }),
    );
  }

  private captureContent(
    content: readonly (TextContent | ImageContent)[],
    inputIds: readonly string[] = [],
  ): {
    content: (TextContent | ImageContent)[];
    attachments: StoredAttachment[];
  } {
    const refs = new Map<string, StoredAttachment>();
    let imageIndex = 0;
    const blocks = content.map((block) => {
      if (block.type === "image") {
        const ref = this.files.captureImage(
          block.data,
          block.mimeType,
          this.manager.getSessionId(),
          inputIds[imageIndex++],
        );
        refs.set(ref.id, ref);
        return { type: "text" as const, text: attachmentPlaceholder(ref.id) };
      }
      if (block.type === "text") {
        const id = attachmentIdFromText(block.text);
        const ref = id ? this.known.get(id) : undefined;
        if (id && ref) {
          refs.set(id, ref);
        }
      }
      return block;
    });
    return { content: blocks, attachments: [...refs.values()] };
  }

  private remember(entry: SessionEntry): StoredAttachment[] {
    if (entry.type !== "custom" || entry.customType !== ATTACHMENT_ENTRY_TYPE) return [];
    const { attachments } = attachmentManifestSchema.parse(entry.data);
    for (const ref of attachments) this.known.set(ref.id, ref);
    return attachments;
  }

  private async hydrateMessage(message: AgentMessage): Promise<AgentMessage> {
    if (
      (message.role !== "user" && message.role !== "toolResult" && message.role !== "custom") ||
      !Array.isArray(message.content)
    )
      return message;
    const hydrated = await Promise.all(
      message.content.map(async (block) => {
        if (block.type !== "text") return block;
        const id = attachmentIdFromText(block.text);
        if (!id) return block;
        if (!this.known.has(id))
          this.known.set(id, this.files.getStoredAttachment(id, this.manager.getSessionId()));
        const [image] = await this.loadImages([id]);
        if (!image) throw new Error("Image attachment is unavailable.");
        return image;
      }),
    );
    const hasImages = hydrated.some((block) => block.type === "image");
    // 纯图片用户消息在模型请求中移除空文本占位块，避免部分提供商拒绝空文本输入。
    const content =
      message.role === "user" && hasImages
        ? hydrated.filter((block) => block.type !== "text" || block.text.length > 0)
        : hydrated;
    return { ...message, content } as AgentMessage;
  }

  private sanitizeDetails(value: unknown, refs: Map<string, StoredAttachment>): unknown {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map((item) => this.sanitizeDetails(item, refs));
    const record = value as Record<string, unknown>;
    if (record["type"] === "attachment" && typeof record["attachmentId"] === "string") {
      const ref =
        this.known.get(record["attachmentId"]) ??
        this.files.getStoredAttachment(record["attachmentId"], this.manager.getSessionId());
      refs.set(ref.id, ref);
      return value;
    }
    const mediaType = record["mimeType"] ?? record["mediaType"];
    const imageField = typeof record["data"] === "string" ? "data" : "blob";
    const imageBytes = record[imageField];
    if (
      typeof imageBytes === "string" &&
      typeof mediaType === "string" &&
      mediaType.startsWith("image/")
    ) {
      const ref = this.files.captureImage(imageBytes, mediaType, this.manager.getSessionId());
      this.known.set(ref.id, ref);
      refs.set(ref.id, ref);
      const reference = { type: "attachment", attachmentId: ref.id, mediaType: ref.mediaType };
      // Embedded MCP resources keep their URI/metadata; only the image blob becomes a reference.
      if (imageField === "blob") return { ...record, blob: reference };
      return {
        ...Object.fromEntries(
          Object.entries(record).filter(([key, item]) => key !== "data" && item !== undefined),
        ),
        ...reference,
      };
    }
    return Object.fromEntries(
      Object.entries(record)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, this.sanitizeDetails(item, refs)]),
    );
  }
}

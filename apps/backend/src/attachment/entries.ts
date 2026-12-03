import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { ATTACHMENT_ENTRY_TYPE, attachmentManifestSchema } from "@meerkat/protocol";

/** 从继承的原生附件清单收集文件 ID，不把用户输入中的普通文本标记当作真实文件。 */
export function attachmentIdsInEntries(entries: readonly SessionEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.type === "custom" && entry.customType === ATTACHMENT_ENTRY_TYPE)
      for (const attachment of attachmentManifestSchema.parse(entry.data).attachments)
        ids.add(attachment.id);
  }
  return ids;
}

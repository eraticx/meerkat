import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  IMAGE_REQUEST_RECEPTION,
  IMAGE_REQUEST_INTENT,
  imageReceptionSchema,
  imageIntentSchema,
} from "@meerkat/protocol";
import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";
import { inconsistent } from "../session/runtime/runtime-sql.js";

/** 在接收事实的提交事务内校验原生身份及来源文件的会话归属，不登记持有者。 */
export function validateImageReceptionEntries(
  storage: SessionRuntimeStorage,
  sessionId: string,
  entries: readonly SessionEntry[],
): void {
  const receipts = entries.filter(
    (entry) => entry.type === "custom" && entry.customType === IMAGE_REQUEST_RECEPTION,
  );
  if (!receipts.length) return;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const entry of receipts) {
    if (entry.type !== "custom") continue;
    const receipt = imageReceptionSchema.parse(entry.data);
    if (receipt.sessionId !== sessionId || receipt.acceptance !== "accepted") continue;
    if (!receipt.intentEntryId || !receipt.userEntryId)
      throw inconsistent("图片接收事实缺少原始输入关联。");
    const intent =
      byId.get(receipt.intentEntryId) ?? storage.getEntry(sessionId, receipt.intentEntryId);
    const user = byId.get(receipt.userEntryId) ?? storage.getEntry(sessionId, receipt.userEntryId);
    if (
      intent?.type !== "custom" ||
      intent.customType !== IMAGE_REQUEST_INTENT ||
      user?.type !== "message" ||
      user.message.role !== "user" ||
      user.parentId !== intent.id
    )
      throw inconsistent("图片接收事实与 intent/User 不匹配。");
    const data = imageIntentSchema.parse(intent.data);
    if (
      data.originSessionId !== sessionId ||
      data.request.requestId !== receipt.requestId ||
      data.attemptId !== receipt.attemptId ||
      data.fingerprint !== receipt.fingerprint
    )
      throw inconsistent("图片接收身份发生冲突。");
    if (receipt.toolInvocationId) {
      const call = storage.getInvocation(sessionId, receipt.toolInvocationId);
      if (
        !call ||
        call.runId !== user.id ||
        call.toolCallId !== receipt.toolCallId ||
        call.toolName !== "generate_images"
      )
        throw inconsistent("图片消费未关联本次问答的真实调用。");
    }
    if (
      data.request.sourceAttachmentId &&
      !storage.sql.get(
        "SELECT 1 FROM attachment WHERE id = ? AND session_id = ?",
        data.request.sourceAttachmentId,
        sessionId,
      )
    )
      throw inconsistent("图片来源不属于当前会话。");
  }
}

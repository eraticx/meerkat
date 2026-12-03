import type { SessionRepository } from "./repository.js";
import type { ImageGenerationRepository } from "../image-generation/repository.js";
import type { AttachmentService } from "../attachment/service.js";
import { recoverStartupRuns } from "./execution/startup-recovery.js";

export interface SessionReconciliation {
  readonly added: number;
  readonly refreshed: number;
  readonly removed: number;
  readonly unreadable: number;
}

/** Session 的非空列保证 Header 随元数据存在；启动仅恢复未完成的 Run，不扫描旧文件。 */
export async function reconcileSessions(
  repository: SessionRepository,
  images: ImageGenerationRepository,
  attachments: AttachmentService,
  recoveryCwd: string,
): Promise<SessionReconciliation> {
  const refreshed = recoverStartupRuns(repository, images, attachments, recoveryCwd);
  return { added: 0, refreshed, removed: 0, unreadable: 0 };
}

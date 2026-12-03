import type { MeerkatDatabase } from "../storage/database.js";
import { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";

/** 提供图片调用事实的运行时存储；附件生命周期由会话管理。 */
export class ImageGenerationRepository {
  public readonly runtime: SessionRuntimeStorage;
  public constructor(database: MeerkatDatabase) {
    this.runtime = new SessionRuntimeStorage(database);
  }
}

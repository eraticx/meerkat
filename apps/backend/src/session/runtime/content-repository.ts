import type { SessionManager, SessionEntry } from "@earendil-works/pi-coding-agent";
import { piSessionHeaderSchema } from "@meerkat/protocol";

import { restoreRuntimeWindow } from "./runtime-window.js";
import { acceptHistoryReplacement, sessionEntries } from "../history/session-history.js";
import {
  commitSessionReplacement,
  type SessionReplacement,
} from "../history/message-replacement.js";
import { inconsistent } from "./runtime-sql.js";
import {
  capturePiEntry,
  type CapturedPiEntry,
  type RuntimeTransaction,
} from "./runtime-transaction.js";
import type { RuntimeCommit, SessionRuntimeStorage } from "./runtime-storage.js";
import { validateImageReceptionEntries } from "../../image-generation/reception-commit.js";
import { serializeRuntimeData, type RuntimeJson } from "./runtime-records.js";

/** One immutable native append prepared outside the write transaction. */
export interface NativeSessionAppend {
  readonly entry: SessionEntry;
  readonly captured: CapturedPiEntry;
}

/** 保存原生 Pi 记录；恢复位置统一取最后提交的 Entry，不打开会话文件。 */
export class SessionContentRepository {
  private readonly replacements = new Map<string, SessionReplacement>();
  public constructor(public readonly runtime: SessionRuntimeStorage) {}

  /** Stages a proved deletion until the replacement's original user input is accepted. */
  public stageReplacement(sessionId: string, replacement: SessionReplacement): () => void {
    if (this.replacements.has(sessionId)) throw inconsistent("会话替换已经准备中。");
    this.replacements.set(sessionId, replacement);
    return () => {
      if (this.replacements.get(sessionId) === replacement) this.replacements.delete(sessionId);
    };
  }

  /** Reads the proved cut without exposing mutable staging state. */
  public replacement(sessionId: string): SessionReplacement | undefined {
    return this.replacements.get(sessionId);
  }

  /** Clears staging and canonical-history exclusions after the replacement input has committed. */
  public finishReplacement(manager: SessionManager): void {
    acceptHistoryReplacement(manager);
    this.replacements.delete(manager.getSessionId());
  }

  /** True only while the replacement input still owns its uncommitted cut. */
  public hasReplacement(sessionId: string): boolean {
    return this.replacements.has(sessionId);
  }

  /** Commits the staged cut inside the new input's write transaction, before appending its records. */
  public commitReplacement(sessionId: string, transaction: RuntimeTransaction): void {
    const replacement = this.replacements.get(sessionId);
    if (replacement) {
      commitSessionReplacement(this.runtime, transaction, sessionId, replacement);
    }
  }

  /**
   * 在同一事务内创建含不可变 Header 的 Session 元数据及初始 Entry。
   * @param createMetadata 将已校验的 Header JSON 写入 Session metadata；失败时整笔创建回滚。
   * @throws Header 缺失、格式或会话身份不符，以及元数据或正文写入失败。
   */
  public create(
    manager: SessionManager,
    createMetadata: (metadataJson: RuntimeJson) => void,
    forkSource?: { sessionId: string; entryId: string },
  ): void {
    const snapshot = manager.getHeader();
    if (!snapshot) throw inconsistent("新会话缺少 Pi header。");
    const header = piSessionHeaderSchema.parse(structuredClone(snapshot));
    if (header.id !== manager.getSessionId()) throw inconsistent("Pi header 与会话身份不一致。");
    if (header.version === undefined) throw inconsistent("Pi header 缺少格式版本。");
    const metadataJson = serializeRuntimeData(header);
    const entries = [...sessionEntries(manager)].map(capturePiEntry);
    this.runtime.write((transaction) => {
      createMetadata(metadataJson);
      for (const entry of entries) transaction.appendEntry(header.id, null, entry);
      // 分叉只恢复已选择路径的新状态；初始化事实已清除源会话 Run 关联。
      this.runtime.taskGroups.rebuild(header.id, manager.getLeafId());
      if (forkSource) {
        transaction.emit(
          { sessionId: header.id, runId: null, toolInvocationId: null },
          {
            type: "session.forked",
            data: {
              version: 1,
              sourceSessionId: forkSource.sessionId,
              entryId: forkSource.entryId,
            },
          },
        );
      }
    });
  }

  /**
   * 同事务提交指定会话的原生正文，并校验图片接收关联。
   * apply 可接管逐条写入及 Run 归属；省略时正文不关联 Run。
   * 返回提交结果及可发布事件；校验或写入失败时事务回滚并抛错。
   */
  public append(
    sessionId: string,
    entries: readonly SessionEntry[],
    apply?: (transaction: RuntimeTransaction, appends: readonly NativeSessionAppend[]) => void,
  ): RuntimeCommit<void> {
    const appends = entries.map((entry) => ({ entry, captured: capturePiEntry(entry) }));
    return this.runtime.write((transaction) => {
      if (apply) apply(transaction, appends);
      else for (const append of appends) transaction.appendEntry(sessionId, null, append.captured);
      validateImageReceptionEntries(this.runtime, sessionId, entries);
      this.runtime.taskGroups.capture(sessionId, entries);
    });
  }

  /** Restores a compaction-aware runtime window; complete canonical history stays in SQLite. */
  public restore(sessionId: string, cwd: string): SessionManager {
    return this.runtime.readView(() =>
      restoreRuntimeWindow(this.runtime, sessionId, cwd, this.runtime.latestEntryId(sessionId)),
    );
  }
}

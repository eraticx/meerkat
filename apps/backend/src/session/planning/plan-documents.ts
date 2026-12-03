import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  MAX_PLAN_CONTENT_BYTES,
  PLAN_DOCUMENT_ENTRY_TYPE,
  PLAN_EXECUTION_ENTRY_TYPE,
  PLAN_SELECTION_ENTRY_TYPE,
  compactUuidSchema,
  planContentSchema,
  planDocumentEntrySchema,
  planExecutionDetailsSchema,
  planSelectionEntrySchema,
  sessionPlanSchema,
  type PlanExecutionDetails,
  type SessionPlan,
  type SessionPlanDocument,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import { getSessionProjection } from "../history/projection-index.js";
import { sessionEntries, sessionBranch } from "../history/session-history.js";

/** 从完整树恢复文件元数据，从完整活动分支恢复选择及已接受版本；导航不回滚正文。 */
export function readSessionPlans(manager: SessionManager): {
  plans: SessionPlan[];
  currentPlanId: string | null;
  planExecutions: PlanExecutionDetails[];
} {
  const projection = getSessionProjection(manager)?.state();
  if (projection)
    return {
      plans: projection.plans,
      currentPlanId: projection.currentPlanId,
      planExecutions: projection.planExecutions,
    };
  const plans = new Map<string, SessionPlan>();
  for (const entry of sessionEntries(manager)) {
    if (entry.type !== "custom" || entry.customType !== PLAN_DOCUMENT_ENTRY_TYPE) continue;
    const parsed = planDocumentEntrySchema.safeParse(entry.data);
    if (parsed.success) plans.set(parsed.data.plan.id, parsed.data.plan);
  }
  let currentPlanId: string | null = null;
  const executions = new Map<string, PlanExecutionDetails>();
  for (const entry of sessionBranch(manager)) {
    if (entry.type === "custom" && entry.customType === PLAN_SELECTION_ENTRY_TYPE) {
      const parsed = planSelectionEntrySchema.safeParse(entry.data);
      if (parsed.success) currentPlanId = parsed.data.planId;
    } else if (
      entry.type === "custom_message" &&
      entry.customType === PLAN_EXECUTION_ENTRY_TYPE &&
      !entry.display
    ) {
      const parsed = planExecutionDetailsSchema.safeParse(entry.details);
      if (parsed.success) {
        const execution = parsed.data;
        executions.set(`${execution.planId}:${execution.revision}`, execution);
      }
    }
  }
  return {
    plans: [...plans.values()],
    currentPlanId,
    planExecutions: [...executions.values()],
  };
}

/** 会话专属 Markdown 存储；调用方负责通过 Host 或顺序工具串行化写入。 */
export class SessionPlans {
  public constructor(
    private readonly manager: SessionManager,
    private readonly sessionsDirectory: string,
  ) {}

  /** 读取指定或当前计划及实际内容哈希；不存在时返回明确的公开错误。 */
  public async read(planId?: string): Promise<SessionPlanDocument> {
    const state = readSessionPlans(this.manager);
    const plan = state.plans.find(({ id }) => id === (planId ?? state.currentPlanId));
    if (!plan) throw new ApiServiceError("SESSION_PLAN_NOT_FOUND", "计划不存在或尚未生成。");
    return readStoredPlanDocument(this.sessionsDirectory, this.manager.getSessionId(), plan);
  }

  /** 原子保存正文后追加元数据并选中计划；更新必须提供读取时的版本。 */
  public async save(input: {
    title: string;
    content: string;
    planId?: string | undefined;
    expectedRevision?: string | undefined;
  }): Promise<SessionPlanDocument> {
    const title = sessionPlanSchema.shape.title.parse(input.title);
    const content = planContentSchema.parse(input.content);
    if (Buffer.byteLength(content, "utf8") > MAX_PLAN_CONTENT_BYTES)
      throw new ApiServiceError("INVALID_REQUEST", "计划正文超过 200 KiB。");
    let previous: SessionPlanDocument | undefined;
    if (input.planId) {
      previous = await this.read(input.planId);
      this.requireRevision(previous, input.expectedRevision);
    } else if (input.expectedRevision) {
      throw new ApiServiceError("INVALID_REQUEST", "新建计划不应提供旧版本。");
    }
    const id = previous?.id ?? randomUUID().replaceAll("-", "");
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, "-")
        .replace(/^-|-$/gu, "")
        .slice(0, 32) || "draft";
    const plan: SessionPlan = {
      id,
      title,
      fileName: previous?.fileName ?? `plan-${slug}-${id}.md`,
      revision: revisionFor(title, content),
      updatedAt: new Date().toISOString(),
    };
    await this.write(plan.fileName, content);
    this.manager.appendCustomEntry(PLAN_DOCUMENT_ENTRY_TYPE, { version: 1, plan });
    this.select(plan.id);
    return { ...plan, content };
  }

  /** 在调用方互斥内校验实施版本，防止执行过期正文。 */
  public requireRevision(plan: SessionPlanDocument, expectedRevision?: string): void {
    if (!expectedRevision || plan.revision !== expectedRevision)
      throw new ApiServiceError(
        "SESSION_PLAN_CONFLICT",
        "计划内容已变化，请重新加载后再保存或实施。",
      );
  }

  /** 选中已存在的计划；选择按分支持久化，不复制正文。 */
  public select(planId: string): void {
    const state = readSessionPlans(this.manager);
    if (!state.plans.some(({ id }) => id === planId))
      throw new ApiServiceError("SESSION_PLAN_NOT_FOUND", "计划不存在。");
    if (state.currentPlanId === planId) return;
    this.manager.appendCustomEntry(PLAN_SELECTION_ENTRY_TYPE, { version: 1, planId });
  }

  /** 分叉复制继承记录引用的最新正文；父子会话之后独立修改和清理。 */
  public async copyTo(manager: SessionManager): Promise<void> {
    const target = new SessionPlans(manager, this.sessionsDirectory);
    const inherited = readSessionPlans(manager);
    for (const reference of inherited.plans) {
      const document = await this.read(reference.id);
      const { content, ...plan } = document;
      await target.write(plan.fileName, content);
      manager.appendCustomEntry(PLAN_DOCUMENT_ENTRY_TYPE, { version: 1, plan });
    }
  }

  private async filePath(fileName: string, create = false): Promise<string> {
    return planFilePath(this.sessionsDirectory, this.manager.getSessionId(), fileName, create);
  }

  private async write(fileName: string, content: string): Promise<void> {
    const file = await this.filePath(fileName, true);
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } catch (error) {
      await handle.close();
      await rm(temporary, { force: true });
      throw error;
    }
    await handle.close();
    try {
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

/** Reads an owned plan with identical path, byte-limit and revision rules, without requiring a Pi Host. */
export async function readStoredPlanDocument(
  sessionsDirectory: string,
  sessionId: string,
  plan: SessionPlan,
): Promise<SessionPlanDocument> {
  try {
    const file = await open(
      await planFilePath(sessionsDirectory, sessionId, plan.fileName),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_PLAN_CONTENT_BYTES)
        throw new ApiServiceError("INVALID_REQUEST", "计划文件无效或超过 200 KiB。");
      const bytes = await file.readFile();
      if (bytes.length > MAX_PLAN_CONTENT_BYTES)
        throw new ApiServiceError("INVALID_REQUEST", "计划文件超过 200 KiB。");
      const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      planContentSchema.parse(content);
      return { ...plan, content, revision: revisionFor(plan.title, content) };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (isMissing(error))
      throw new ApiServiceError("SESSION_PLAN_NOT_FOUND", "计划文件已丢失，请重新生成。");
    throw error;
  }
}

async function planFilePath(
  sessionsDirectory: string,
  id: string,
  fileName: string,
  create = false,
): Promise<string> {
  const sessionId = requireSessionDirectoryId(id);
  sessionPlanSchema.shape.fileName.parse(fileName);
  const root = await realpath(sessionsDirectory);
  const directory = join(root, sessionId, "plans");
  if (create) {
    const sessionDirectory = join(root, sessionId);
    await mkdir(sessionDirectory, { recursive: true, mode: 0o700 });
    if ((await realpath(sessionDirectory)) !== sessionDirectory)
      throw new ApiServiceError("INVALID_REQUEST", "计划目录不能指向其他位置。");
    await mkdir(directory, { recursive: true, mode: 0o700 });
  }
  if ((await realpath(directory)) !== directory)
    throw new ApiServiceError("INVALID_REQUEST", "计划目录不能指向其他位置。");
  return join(directory, fileName);
}

/** 仅清理指定会话的伴随文件目录，不影响项目工作目录。 */
export async function deleteSessionPlans(
  sessionsDirectory: string,
  sessionId: string,
): Promise<void> {
  await rm(join(sessionsDirectory, requireSessionDirectoryId(sessionId)), {
    recursive: true,
    force: true,
  });
}

function requireSessionDirectoryId(sessionId: string): string {
  compactUuidSchema.parse(sessionId.replaceAll("-", ""));
  if (!/^[a-f0-9-]+$/u.test(sessionId)) throw new Error("会话目录标识无效。");
  return sessionId;
}

function revisionFor(title: string, content: string): string {
  return createHash("sha256")
    .update(JSON.stringify([title, content]), "utf8")
    .digest("hex");
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

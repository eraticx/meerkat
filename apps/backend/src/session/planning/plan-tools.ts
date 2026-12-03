import { z } from "zod";
import { createRegisteredTool, textToolResult, type AgentToolSet } from "@meerkat/tool-execution";
import { compactUuidSchema, planContentSchema, sessionPlanSchema } from "@meerkat/protocol";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { readSessionMode } from "./planning.js";
import { SessionPlans } from "./plan-documents.js";
import { ApiServiceError } from "../../server/errors.js";

// 工具边界允许显式 null，兼容要求补齐全部字段的模型接口；存储层仍使用 undefined。
const readInput = z
  .object({
    planId: compactUuidSchema
      .nullish()
      .describe("读取当前计划时设为 null 或省略；读取指定计划时使用真实的计划 ID。"),
  })
  .strict();
const writeInput = z
  .object({
    planId: compactUuidSchema
      .nullish()
      .describe("新建计划时设为 null 或省略；更新时必须使用 read_plan 返回的 id，禁止占位值。"),
    expectedRevision: sessionPlanSchema.shape.revision
      .nullish()
      .describe("新建计划时设为 null 或省略；更新时必须使用 read_plan 返回的 revision。"),
    title: sessionPlanSchema.shape.title,
    content: planContentSchema,
  })
  .strict();

const PLAN_WRITE_HINT =
  "新建计划请将 planId 和 expectedRevision 均设为 null；更新请先调用 read_plan（planId 设为 null），使用返回的 id 和 revision。";

/** 为计划查找失败补充工具参数的纠正方式，其余错误保持原有语义。 */
function explainPlanLookupError(error: unknown): never {
  if (error instanceof ApiServiceError && error.code === "SESSION_PLAN_NOT_FOUND")
    throw new ApiServiceError(error.code, `${error.message} ${PLAN_WRITE_HINT}`);
  throw error;
}

/** 创建当前会话的计划工具；空参数支持 null，写入仅在计划模式中串行执行且更新仍校验版本。 */
export function createPlanTools(manager: SessionManager, sessionsDirectory: string): AgentToolSet {
  const plans = new SessionPlans(manager, sessionsDirectory);
  return {
    read_plan: createRegisteredTool({
      permission: { kind: "read" },
      name: "read_plan",
      description:
        "读取当前会话的 Markdown 计划及版本；planId 设为 null 或省略时读取当前计划。修改已有计划前先读取最新正文；首次新建无需读取尚不存在的计划。",
      inputSchema: z.toJSONSchema(readInput),
      execute: async (input) => {
        const { planId } = readInput.parse(input);
        const plan = await plans.read(planId ?? undefined).catch(explainPlanLookupError);
        return textToolResult(JSON.stringify(plan), { plan });
      },
    }),
    write_plan: createRegisteredTool({
      permission: {
        kind: "edit",
        check: () =>
          readSessionMode(manager) === "plan"
            ? { behavior: "allow" }
            : { behavior: "deny", reason: "请先进入计划模式再修改计划。" },
      },
      name: "write_plan",
      description:
        "在计划模式下保存完整 Markdown 计划。首次生成或用户明确新建时，将 planId 和 expectedRevision 均设为 null（也可同时省略），禁止填写全零等占位值。更新前先调用 read_plan，必须使用返回的 id 作为 planId、revision 作为 expectedRevision。只操作当前会话的 plan-*.md，标题修改不改变文件名，正文限 200 KiB。",
      inputSchema: z.toJSONSchema(writeInput),
      executionMode: "sequential",
      execute: async (input, context) => {
        context.abortSignal?.throwIfAborted();
        if (readSessionMode(manager) !== "plan")
          throw new ApiServiceError("INVALID_REQUEST", "请先进入计划模式再修改计划。");
        const value = writeInput.parse(input);
        const planId = value.planId ?? undefined;
        const expectedRevision = value.expectedRevision ?? undefined;
        if (Boolean(planId) !== Boolean(expectedRevision))
          throw new ApiServiceError(
            "INVALID_REQUEST",
            `planId 和 expectedRevision 必须同时为空或同时提供。 ${PLAN_WRITE_HINT}`,
          );
        if (planId === "0".repeat(32) || expectedRevision === "0".repeat(64))
          throw new ApiServiceError(
            "INVALID_REQUEST",
            `planId 和 expectedRevision 不能填写全零占位值。 ${PLAN_WRITE_HINT}`,
          );
        const plan = await plans
          .save({ ...value, planId, expectedRevision })
          .catch(explainPlanLookupError);
        const metadata = sessionPlanSchema.parse({
          id: plan.id,
          title: plan.title,
          fileName: plan.fileName,
          revision: plan.revision,
          updatedAt: plan.updatedAt,
        });
        return textToolResult(
          `计划已保存：${plan.fileName}\nplanId：${plan.id}\n版本：${plan.revision}`,
          { plan: metadata },
        );
      },
    }),
  };
}

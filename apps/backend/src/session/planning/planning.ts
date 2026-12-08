import type {
  InlineExtension,
  SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  PLAN_EXECUTION_ENTRY_TYPE,
  PLAN_MODE_ENTRY_TYPE,
  planModeEntryDataSchema,
  planExecutionDetailsSchema,
  type SessionMode,
} from "@meerkat/protocol";
import { readSessionPlans } from "./plan-documents.js";
import { getSessionProjection } from "../history/projection-index.js";
import { sessionBranch } from "../history/session-history.js";

/** 从完整活动分支恢复工作模式，不依赖压缩后的上下文或客户端分页。 */
export function readSessionMode(manager: SessionManager): SessionMode {
  return (
    getSessionProjection(manager)?.state().mode ??
    readSessionBranchMode([...sessionBranch(manager)])
  );
}

/** 从按祖先到叶节点排列的分支恢复模式；仅解析模式标记，不构建会话或图片快照。 */
export function readSessionBranchMode(branch: readonly SessionEntry[]): SessionMode {
  let mode: SessionMode = "normal";
  for (const entry of branch) {
    if (entry.type === "custom" && entry.customType === PLAN_MODE_ENTRY_TYPE) {
      const parsed = planModeEntryDataSchema.safeParse(entry.data);
      if (parsed.success) mode = parsed.data.mode;
    } else if (entry.type === "custom_message" && entry.customType === PLAN_EXECUTION_ENTRY_TYPE) {
      planExecutionDetailsSchema.parse(entry.details);
      mode = "normal";
    }
  }
  return mode;
}

/** 在 Host 互斥范围内追加模式变更；相同模式不重复追加记录。 */
export function writeSessionMode(manager: SessionManager, mode: SessionMode): void {
  if (readSessionMode(manager) === mode) return;
  manager.appendCustomEntry(PLAN_MODE_ENTRY_TYPE, { version: 1, mode });
}

/** 只识别开头的完整 /plan token，避免将 /planner 或普通正文误判为指令。 */
export function isPlanInvocation(text: string): boolean {
  return /^\/plan(?:\s|$)/u.test(text.trimStart());
}

/** 每次请求恢复模式和当前计划；正文按需通过工具读取，不依赖压缩后的聊天历史。 */
export function createPlanningExtension(
  manager: SessionManager,
  canWritePlan = false,
): InlineExtension {
  return {
    name: "meerkat-planning",
    hidden: true,
    factory: (pi) => {
      pi.on("context_with_system", (event) => {
        const instructions =
          readSessionMode(manager) === "plan"
            ? [
                "当前处于计划模式。先调查项目现状、讨论需求和方案；此模式下禁止修改项目代码或文档、安装依赖、构建、部署或其他实施操作，即使用户要求开始修改，也必须先由用户点击计划的实施入口或切换到普通工作模式。",
                "可以使用读取、检索工具以及只读的 Bash、MCP 调用开展调查。除通过 write_plan 保存当前会话计划外，禁止使用 edit、write 或借助 Shell、MCP、Codemode 等间接修改文件或执行其他实施操作。调用前确认操作只用于调查，无法确认时不要执行。",
                "自动审批和完全访问仅决定工具是否需要审批，不会解除计划模式的只读约束。用户在聊天中要求修改或开始实施不代表模式已切换，应将需求整理到计划，并提示用户通过界面进入实施。",
                "信息不足时说明关键问题和合理假设。需求明确并形成有意义的方案后，将目标、范围、现状、方案取舍、实施步骤、验收条件和待确认问题写入会话 Markdown 计划；不要仅因进入计划模式创建空文件。",
                canWritePlan
                  ? "使用 read_plan 读取最新正文和版本，使用 write_plan 保存完整正文。首次生成或用户明确新建时，将 planId 和 expectedRevision 均设为 null（也可同时省略），不要填写全零等占位值，也无需先读取尚不存在的计划。已有当前计划时默认更新，先调用 read_plan（planId 设为 null）并使用返回的 id 和 revision；只有用户明确要求新建时才创建另一份计划。工具报错后按提示纠正参数，不要原样重复失败调用。后续讨论应同步到计划文件；聊天回复说明主要结论和修改要点，界面提供计划查看、编辑和实施入口。"
                  : "当前智能体未启用计划文件写入工具，请通过普通回复讨论方案，并明确说明计划尚未保存。",
                "计划模式持续到用户切回普通工作模式；需要实施时提示用户点击计划的实施入口或切换模式。",
              ].join("\n\n")
            : canWritePlan
              ? "当前处于普通工作模式。按用户目标和现有工具权限工作；需要创建或更新会话计划时可直接使用 read_plan / write_plan。"
              : "当前处于普通工作模式。按用户目标和现有工具权限工作。";
        const { plans, currentPlanId } = readSessionPlans(manager);
        const currentPlan = plans.find(({ id }) => id === currentPlanId);
        const planContext = currentPlan
          ? `当前会话计划：${JSON.stringify(currentPlan)}。正文以 read_plan 返回的最新内容为准；文件属于当前会话，删除会话时自动清理。`
          : "当前会话尚未选中计划。";
        return {
          messages: [
            ...event.messages,
            {
              role: "system" as const,
              content: "",
              sections: { meerkat_workflow: `${instructions}\n\n${planContext}` },
              timestamp: 0,
            },
          ],
        };
      });
    },
  };
}

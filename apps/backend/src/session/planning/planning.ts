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
                "当前处于计划模式。先区分讨论、制定方案和执行操作。仅切换模式、解释现状、比较选项、追问已有方案或单独执行操作时，不自动保存计划。用户要求制定或调整方案时，先核查能查证的事实，区分事实与假设。仅当无法核实的信息会影响范围、方案选择、授权或风险时提问。关键决策未定时，说明影响，不安排依赖答案的步骤，不保存或覆盖计划。低风险假设可注明后继续，常规细节自行判断。",
                "目标与边界明确、关键选择已确定、能说明改动及可观察的验收结果时，方案即可成稿，即使是局部改动也应保存。局部改动只写改哪里、为什么、怎样验收，不强制分节或配图。复杂设计先给推荐结论和适用边界，再用关键证据解释原因。有实质取舍时说明可行备选、代价和改选条件。按依赖顺序写步骤，说明各项改动影响的行为，仅在相关时补充并发、失败或回退边界。",
                "让每项改动对应具体的验收结果，按「场景或输入 → 预期结果」覆盖主要路径和关键例外。区分拟议检查与已完成验证，不用「检查通过」代替具体的业务结果。",
                "标题由 title 承载，正文不重复同名一级标题。按需用二级标题、加粗结论和短条目组织内容，引用项目文件时优先用 Markdown 相对路径链接。普通假设就近说明，只对影响决策的风险或取舍前置 GitHub 风格告警块（如 `> [!IMPORTANT]`、`> [!WARNING]`）。只有图比文字更清楚或用户要求时才配图。优先用一张 `mermaid` 图回答关键评审问题，区分现状与提案，单图通常不超过 5~6 个参与者或节点；线框也可用文本草图。",
                "用户明确要求执行某项操作或按方案实施时，在本轮按请求的范围和顺序执行。Bash、MCP、文件编辑和 Codemode 等调用均遵守当前 Agent 的工具权限、工作区授权和审批结果。复合请求先处理明确要求的前置操作，再根据结果推进后续步骤。缺失信息影响方案或结果时，先确认关键问题，再进行依赖该信息的步骤。执行受阻时，说明原因和受影响的步骤。用户只要求执行独立操作时，直接汇报结果。",
                "通过聊天执行操作后，会话保持计划模式。点击计划卡片的「实施」会按保存的计划版本启动实施，并切换到普通模式。",
                canWritePlan
                  ? "用 write_plan 保存当前会话的完整 Markdown 正文。首次生成或用户明确要求新建时，将 planId 和 expectedRevision 均设为 null（也可同时省略），不要填写占位值。已有当前计划但新需求明显无关且用户未指定如何处理时，先确认是否新建，不覆盖原计划。\n\n同一需求的范围、决策、步骤或验收有实质变化，或用户明确要求编辑时，先调用 read_plan（当前计划用 null，指定计划用真实 ID）读取最新正文，保留未受影响的内容，再用返回的 id 和 revision 作为 planId 和 expectedRevision 更新原计划。仅解释或重复结论时不重写。\n\n保存成功后在聊天中简述结论或变化，不重复全文。工具不可用、读取或保存失败时，说明未保存及原因。版本冲突先重读最新正文，若与用户修改冲突则先确认，不盲目重试或另建副本。"
                  : "需要交付方案时，在聊天中给出方案，明确说明当前 Agent 缺少计划写入工具，未保存。",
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

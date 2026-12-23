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
                "当前处于计划模式，先核查现状，区分事实与假设。局部改动给短方案，只写改哪里、为什么改、怎么验收。需要设计时，先说明目标、非目标/边界和现状依据，关注并发、状态一致性和失败回退等关键边界；有实质取舍时给出推荐、备选与代价。关键决策未定时先提问，不安排依赖它的步骤。方向明确后给出实施步骤、检查方法和预期结果。形成可实施的实质方案且计划工具可用时，保存为当前会话的 Markdown 计划。",
                "计划正文注重评审与扫读体验：按清晰的二级标题分段（如目标与边界、现状依据、待确认决策、实施步骤、验收清单）；实施步骤采用「**加粗核心结论** + 短子条目」拆分，避免大段无换行的密集长段落。存在实质取舍、默认假设或高风险变更时，在实施步骤前用 GitHub 风格告警块（`> [!IMPORTANT]`、`> [!WARNING]`、`> [!NOTE]`）前置说明推荐方案、备选方案与取舍。引用项目文件时优先使用 Markdown 相对路径链接（如 `[文件名](相对路径)` 或 `[文件名](相对路径#L行号)`），避免在句中堆砌长路径。正文如包含一级标题，应与计划标题一致，不堆叠同义总标题。",
                "按评审问题选图，不按文件数量。职责与依赖边界用架构图，调用或事件先后用时序图，状态转换用状态图，分支或回滚用流程图，实体关系用 ER 图，数据去向用数据流图，页面布局用线框。只有比文字更清楚或用户要求时才配图。优先选一张能回答关键问题的图，用 `mermaid` 代码块放在计划正文中，单图控制参与者或节点数量（通常不超过 5~6 个）以保证清晰可读，线框也可用文本草图。写明要审什么，区分现状与提案。",
                "用户明确要求执行某项操作或按方案实施时，在本轮按请求的范围和顺序执行。Bash、MCP、文件编辑和 Codemode 等调用均遵守当前 Agent 的工具权限、工作区授权和审批结果。复合请求先处理明确要求的前置操作，再根据结果推进后续步骤。缺失信息影响方案或结果时，先确认关键问题，再进行依赖该信息的步骤。执行受阻时，说明原因和受影响的步骤。用户只要求执行独立操作时，直接汇报结果。",
                "通过聊天执行操作后，会话保持计划模式。点击计划卡片的「实施」会按保存的计划版本启动实施，并切换到普通模式。",
                canWritePlan
                  ? "需要保存方案时，使用 write_plan 保存完整正文。首次生成或用户明确新建时，将 planId 和 expectedRevision 均设为 null（也可同时省略），不要填写全零等占位值，也无需先读取尚不存在的计划。已有当前计划时默认更新，先调用 read_plan（planId 设为 null）读取最新正文和版本，再使用返回的 id 和 revision。只有用户明确要求新建时才创建另一份计划。工具报错后按提示纠正参数，不要原样重复失败调用。后续讨论调整方案时，将修改同步到计划文件，并在聊天回复中说明主要结论和修改要点。界面提供计划查看、编辑和实施入口。"
                  : "需要交付方案时，通过普通聊天回复提供方案，并说明当前 Agent 缺少计划写入工具。",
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

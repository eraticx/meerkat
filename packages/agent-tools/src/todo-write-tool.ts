import { Tool, type AgentTool, type ToolExecutor } from "@meerkat/tool-execution";

import { objectSchema, stringProperty } from "./tool-input.js";

/**
 * 创建任务组写工具；持久化和会话生命周期由 Host 注入的执行器负责。
 * @param execute 校验组版本并同事务提交完整状态的执行器；失败应返回错误或抛出异常。
 * @returns 只接受新版任务组参数的 Pi 工具，不保留匿名旧列表兼容。
 */
export function createTodoWriteTool(execute: ToolExecutor): AgentTool {
  return new Tool({
    name: "todowrite",
    executionMode: "sequential",
    description: [
      "仅用于需要分阶段实施的复杂任务；简单问答无需创建任务。",
      "新目标传 groupId=null、expectedRevision=null 创建新组；继续原目标沿用原 groupId，先用 todoread 获取最新版本。",
      "每次提交目标组的完整 todos，不合并其他任务组；最多一条 in_progress，完成标 completed，弃用标 cancelled。",
      "组状态为 active、paused、completed 或 cancelled；暂停保留各步骤进度，明确恢复才设为 active。",
      "新消息可能是讨论或无关话题，不能仅因还有未完成任务就继续执行。版本冲突后重新读取，不覆盖最新进度。",
    ].join("\n"),
    inputSchema: objectSchema(
      {
        groupId: { type: ["string", "null"], description: "任务组业务 ID；创建新组传 null。" },
        expectedRevision: {
          type: ["integer", "null"],
          minimum: 1,
          description: "读取到的最新组版本；创建新组传 null。",
        },
        title: {
          type: ["string", "null"],
          description: "目标标题，最多 150 个字符；创建新组必填，更新时传 null 沿用已有标题。",
        },
        status: {
          type: "string",
          enum: ["active", "paused", "completed", "cancelled"],
          description: "整组任务的业务状态。",
        },
        todos: {
          type: "array",
          minItems: 1,
          description: "目标组的完整步骤列表；取消整组用组状态 cancelled。",
          items: objectSchema(
            {
              content: stringProperty("步骤描述；最多 150 个字符，超出截断。"),
              status: {
                type: "string",
                enum: ["pending", "in_progress", "completed", "cancelled"],
              },
              priority: { type: "string", enum: ["high", "medium", "low"] },
            },
            ["content", "status", "priority"],
          ),
        },
      },
      ["groupId", "expectedRevision", "title", "status", "todos"],
    ),
    execute,
  });
}

/**
 * 创建任务组读工具，数据由 Host 从当前会话任务表读取。
 * @param execute 按业务 ID 读取详情或按不透明游标列出摘要的执行器。
 * @returns 不修改任务状态、可读取暂停组完整步骤的 Pi 工具。
 */
export function createTodoReadTool(execute: ToolExecutor): AgentTool {
  return new Tool({
    name: "todoread",
    description:
      "从任务表读取当前会话的任务。groupId=null 列出组摘要；指定 groupId 读取完整步骤与 revision。继续旧任务或处理版本冲突前先读取。分页使用返回的 cursor，首次传 null。",
    inputSchema: objectSchema(
      {
        groupId: { type: ["string", "null"], description: "指定组业务 ID，或 null 以列出任务组。" },
        cursor: {
          type: ["string", "null"],
          description: "列表下一页游标；首次或读取指定组时传 null。",
        },
      },
      ["groupId", "cursor"],
    ),
    execute,
  });
}

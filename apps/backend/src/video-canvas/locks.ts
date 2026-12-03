import type { CanvasDefinition, CanvasExecution } from "@meerkat/protocol";
import { ApiServiceError } from "../server/errors.js";

/** 从未关闭执行及不可变输入关系推导业务锁，不持久化输入副本或另建锁表。 */
export function canvasLocks(
  definition: CanvasDefinition,
  execution: CanvasExecution | null,
): { nodeIds: Set<string>; referenceIds: Set<string> } {
  const nodeIds = new Set<string>();
  const referenceIds = new Set<string>();
  if (!execution || execution.closedAt !== null) return { nodeIds, referenceIds };
  nodeIds.add(execution.nodeId);
  const target = definition.nodes.find((node) => node.nodeId === execution.nodeId);
  const mentioned = new Set(
    target?.nodeType === "image"
      ? target.config.generation?.prompt.segments.flatMap((segment) =>
          segment.type === "reference" ? [segment.referenceId] : [],
        )
      : [],
  );
  for (const reference of definition.references) {
    if (
      reference.targetNodeId !== execution.nodeId ||
      (execution.action === "optimize-prompt" && !mentioned.has(reference.id))
    )
      continue;
    referenceIds.add(reference.id);
    if (execution.action !== "optimize-prompt" && reference.source.kind === "node-output")
      nodeIds.add(reference.source.nodeId);
  }
  return { nodeIds, referenceIds };
}

/** 定义写入事务内检查所有受保护节点与关系，包括删除源节点导致的隐式移除。 */
export function assertCanvasUnlocked(
  previous: CanvasDefinition,
  next: CanvasDefinition,
  execution: CanvasExecution | null,
): void {
  const locks = canvasLocks(previous, execution);
  for (const id of locks.nodeIds) {
    if (
      JSON.stringify(previous.nodes.find((node) => node.nodeId === id)) !==
      JSON.stringify(next.nodes.find((node) => node.nodeId === id))
    )
      throw new ApiServiceError(
        "CANVAS_BUSY",
        "该节点是活动操作的目标或输入，结束执行后才能修改。",
      );
  }
  for (const id of locks.referenceIds) {
    if (
      JSON.stringify(previous.references.find((reference) => reference.id === id)) !==
      JSON.stringify(next.references.find((reference) => reference.id === id))
    )
      throw new ApiServiceError("CANVAS_BUSY", "本次操作正在使用此引用，结束执行后才能修改。");
  }
  if (execution?.closedAt === null && execution.action !== "optimize-prompt") {
    const references = (definition: CanvasDefinition) =>
      definition.references.filter((reference) => reference.targetNodeId === execution.nodeId);
    if (JSON.stringify(references(previous)) !== JSON.stringify(references(next)))
      throw new ApiServiceError("CANVAS_BUSY", "媒体生成期间不能增删或重排输入引用。");
  }
}

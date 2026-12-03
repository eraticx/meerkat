import type { CanvasDefinition, CanvasNode, CanvasWorkflow } from "@meerkat/protocol";

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const source = (node: CanvasNode) => ({
  content: node.config.content,
  selectedResultId: node.selectedResultId,
});
const withoutSource = (node: CanvasNode) =>
  node.nodeType === "image" || node.nodeType === "video"
    ? { ...node, selectedResultId: null, config: { ...node.config, content: null } }
    : node;

/**
 * 仅合并可证明由首次收口产生的当前媒体变化。并发编辑内容时返回 null。
 * previous 必须是本地草稿的基础服务端版本，next 为更高版本的同一工作流。
 */
export function mergeCanvasGeneratedMedia(
  previous: CanvasWorkflow,
  next: CanvasWorkflow,
  draft: CanvasDefinition,
): CanvasDefinition | null {
  if (
    previous.workflowId !== next.workflowId ||
    next.definitionRevision <= previous.definitionRevision ||
    previous.definition.nodes.length !== next.definition.nodes.length ||
    !same(previous.definition.references, next.definition.references)
  )
    return null;
  const merged = structuredClone(draft);
  let changed = false;
  for (const node of next.definition.nodes) {
    const old = previous.definition.nodes.find((item) => item.nodeId === node.nodeId);
    if (!old || !same(withoutSource(old), withoutSource(node))) return null;
    if (same(source(old), source(node))) continue;
    if (node.nodeType !== "image" && node.nodeType !== "video") return null;
    const local = merged.nodes.find((item) => item.nodeId === node.nodeId);
    const action = node.nodeType === "video" ? "generate-video" : "generate-image";
    const groups = node.nodeType === "video" ? next.videoGroups : next.imageGroups;
    const group = groups[node.nodeId];
    const first = group?.results.find((result) => result.available && result.asset);
    const execution = next.latestExecutions.find(
      (item) => item.nodeId === node.nodeId && item.action === action,
    );
    const before = previous.latestExecutions.find(
      (item) => item.nodeId === node.nodeId && item.action === action,
    );
    if (
      local?.nodeType !== node.nodeType ||
      !same(source(local), source(old)) ||
      node.config.content !== null ||
      !first ||
      node.selectedResultId !== first.id ||
      execution?.executionId !== group?.executionId ||
      execution?.metadata.phase !== "results-settled" ||
      (before?.executionId === execution.executionId && before.metadata.phase === "results-settled")
    )
      return null;
    local.config.content = null;
    local.selectedResultId = node.selectedResultId;
    changed = true;
  }
  return changed ? merged : null;
}

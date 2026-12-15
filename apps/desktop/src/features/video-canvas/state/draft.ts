import {
  canvasDefinitionSchema,
  type CanvasDefinition,
  type CanvasImageNode,
  type CanvasPrompt,
  type CanvasReference,
  type CanvasVideoNode,
  type CanvasWorkflow,
  type VideoAsset,
} from "@meerkat/protocol";

/** 每个新节点和引用生成独立身份，绝不复用历史执行或原节点 ID。 */
export function canvasId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

/** 创建图片节点，分别初始化当前内容和生成草稿。 */
export function newImageNode(title = "图片"): CanvasImageNode {
  return {
    nodeId: canvasId(),
    nodeType: "image",
    selectedResultId: null,
    config: {
      title,
      content: null,
      generation: {
        prompt: { segments: [] },
        actions: {
          "optimize-prompt": { model: { providerId: null, modelConfigId: null }, parameters: {} },
          "generate-image": {
            model: { providerId: null, modelConfigId: null },
            parameters: {},
          },
        },
      },
    },
  };
}

/** 获取草稿的首帧引用。仅在来源与已保存定义一致时复用它的图片元数据。 */
export function videoNodeFirstFrame(
  draft: CanvasDefinition,
  workflow: CanvasWorkflow | null,
  nodeId: string,
) {
  const reference = draft.references.find(
    (ref) => ref.targetNodeId === nodeId && ref.usage === "first-frame",
  );
  const saved = workflow?.definition.references.find((ref) => ref.id === reference?.id);
  const image =
    reference && JSON.stringify(saved?.source) === JSON.stringify(reference.source)
      ? workflow?.referenceImages[reference.id]
      : undefined;
  return { reference, image };
}

/** 初始化视频草稿，首帧来源由独立引用表达。 */
export function newVideoGeneration(): NonNullable<CanvasVideoNode["config"]["generation"]> {
  return {
    prompt: "",
    actions: {
      "generate-video": { model: { providerId: null, modelConfigId: null }, parameters: {} },
    },
  };
}

/** 创建视频节点和默认生成草稿。 */
export function newVideoNode(title = "视频"): CanvasVideoNode {
  return {
    nodeId: canvasId(),
    nodeType: "video",
    selectedResultId: null,
    config: { title, content: null, generation: newVideoGeneration() },
  };
}

/** 图片节点按顺序添加输入，视频节点更新唯一首帧。 */
export function addCanvasReference(
  definition: CanvasDefinition,
  targetNodeId: string,
  source: CanvasReference["source"],
  mention = false,
): CanvasDefinition {
  const next = structuredClone(definition);
  const target = next.nodes.find((node) => node.nodeId === targetNodeId);
  if (target?.nodeType === "video") {
    const firstFrame = next.references.find((item) => item.targetNodeId === targetNodeId);
    if (firstFrame) firstFrame.source = source;
    else
      next.references.push({
        id: canvasId(),
        targetNodeId,
        source,
        usage: "first-frame",
        order: 0,
      });
    return canvasDefinitionSchema.parse(next);
  }
  let reference = next.references.find(
    (item) =>
      item.targetNodeId === targetNodeId && JSON.stringify(item.source) === JSON.stringify(source),
  );
  if (!reference) {
    const references = next.references
      .filter((item) => item.targetNodeId === targetNodeId)
      .sort((a, b) => a.order - b.order);
    references.forEach((item, index) => {
      item.order = index;
    });
    reference = {
      id: canvasId(),
      targetNodeId,
      source,
      usage: "input-image",
      order: references.length,
    };
    next.references.push(reference);
  }
  if (mention && target?.nodeType === "image" && target.config.generation)
    target.config.generation.prompt.segments.push({ type: "reference", referenceId: reference.id });
  return canvasDefinitionSchema.parse(next);
}

/** 确保图片节点存在目标输入图引用（不替换已有引用），并同步更新该节点的提示词草稿。 */
export function applyCanvasPromptWithReference(
  definition: CanvasDefinition,
  targetNodeId: string,
  source: CanvasReference["source"],
  referenceId: string,
  prompt: CanvasPrompt,
): CanvasDefinition {
  const next = structuredClone(definition);
  const target = next.nodes.find((node) => node.nodeId === targetNodeId);
  if (target?.nodeType !== "image" || !target.config.generation) return definition;
  let reference = next.references.find(
    (item) =>
      item.targetNodeId === targetNodeId && JSON.stringify(item.source) === JSON.stringify(source),
  );
  if (!reference) {
    const references = next.references
      .filter((item) => item.targetNodeId === targetNodeId)
      .sort((a, b) => a.order - b.order);
    references.forEach((item, index) => {
      item.order = index;
    });
    reference = {
      id: referenceId,
      targetNodeId,
      source,
      usage: "input-image",
      order: references.length,
    };
    next.references.push(reference);
  }
  target.config.generation.prompt = prompt;
  return canvasDefinitionSchema.parse(next);
}

/** 返回直接或间接引用当前节点的下游画布节点 ID，避免 @ 补全列出成环候选。 */
export function downstreamCanvasNodeIds(
  definition: CanvasDefinition,
  sourceNodeId: string,
): ReadonlySet<string> {
  const children = new Map<string, string[]>();
  for (const reference of definition.references) {
    if (reference.source.kind !== "node-output") continue;
    const targets = children.get(reference.source.nodeId) ?? [];
    targets.push(reference.targetNodeId);
    children.set(reference.source.nodeId, targets);
  }
  const visited = new Set<string>();
  const queue = [...(children.get(sourceNodeId) ?? [])];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    for (const next of children.get(current) ?? []) queue.push(next);
  }
  return visited;
}

/** 删除关系时同时移除它的全部结构化标签，避免隐藏图片继续参与输入。 */
export function removeCanvasReferences(
  definition: CanvasDefinition,
  ids: ReadonlySet<string>,
): CanvasDefinition {
  const next = structuredClone(definition);
  next.references = next.references.filter((reference) => !ids.has(reference.id));
  for (const node of next.nodes)
    if (node.nodeType === "image" && node.config.generation)
      node.config.generation.prompt.segments = node.config.generation.prompt.segments.filter(
        (segment) => segment.type !== "reference" || !ids.has(segment.referenceId),
      );
  return next;
}

/** 删除节点及其来源、目标关系，历史和媒体保持原归属。 */
export function deleteCanvasNodes(
  definition: CanvasDefinition,
  nodeIds: ReadonlySet<string>,
): CanvasDefinition {
  const references = new Set(
    definition.references
      .filter(
        (reference) =>
          nodeIds.has(reference.targetNodeId) ||
          (reference.source.kind === "node-output" && nodeIds.has(reference.source.nodeId)),
      )
      .map((reference) => reference.id),
  );
  const next = removeCanvasReferences(definition, references);
  next.nodes = next.nodes.filter((node) => !nodeIds.has(node.nodeId));
  return next;
}

/** 复制选中集合并重映射引用；原候选复制为本地内容，绝不挪用候选归属。 */
export function duplicateCanvasNodes(
  definition: CanvasDefinition,
  ids: ReadonlySet<string>,
  currentMedia: Readonly<Record<string, VideoAsset>>,
): { definition: CanvasDefinition; nodeIds: string[] } {
  const next = structuredClone(definition);
  const nodeIds = new Map([...ids].map((id) => [id, canvasId()]));
  const referenceIds = new Map<string, string>();
  for (const reference of definition.references.filter((item) => ids.has(item.targetNodeId))) {
    const copied = structuredClone(reference);
    copied.id = canvasId();
    copied.targetNodeId = nodeIds.get(reference.targetNodeId) ?? reference.targetNodeId;
    if (copied.source.kind === "node-output")
      copied.source.nodeId = nodeIds.get(copied.source.nodeId) ?? copied.source.nodeId;
    referenceIds.set(reference.id, copied.id);
    next.references.push(copied);
  }
  for (const original of definition.nodes.filter((node) => ids.has(node.nodeId))) {
    const copy = structuredClone(original);
    copy.nodeId = nodeIds.get(original.nodeId) ?? canvasId();
    copy.config.title = `${original.config.title} 副本`.slice(0, 200);
    if (copy.selectedResultId !== null) {
      const asset = currentMedia[original.nodeId];
      if (!asset || (copy.nodeType !== "image" && copy.nodeType !== "video"))
        throw new Error("当前候选文件不可用，请先修复后复制。");
      copy.config.content = { assetId: asset.id };
      copy.selectedResultId = null;
    }
    if (copy.nodeType === "image" && copy.config.generation)
      copy.config.generation.prompt.segments = copy.config.generation.prompt.segments.map(
        (segment) =>
          segment.type === "reference"
            ? {
                ...segment,
                referenceId: referenceIds.get(segment.referenceId) ?? segment.referenceId,
              }
            : segment,
      );
    next.nodes.push(copy);
  }
  return { definition: canvasDefinitionSchema.parse(next), nodeIds: [...nodeIds.values()] };
}

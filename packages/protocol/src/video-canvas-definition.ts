import { z } from "zod";
import { imageMediaTypeSchema } from "./attachments.js";
import { compactUuidSchema } from "./uuid.js";
import { canvasImageGenerationSchema, canvasVideoGenerationSchema } from "./video-canvas.js";
import { videoAssetSchema } from "./video-assets.js";
import {
  canvasExecutionModelSnapshotSchema,
  canvasExecutionResultSchema,
  canvasExecutionSummarySchema,
} from "./video-canvas-execution.js";

const nodeBase = { nodeId: compactUuidSchema, selectedResultId: compactUuidSchema.nullable() };
const title = z.string().trim().min(1).max(200);
const mediaContent = z.object({ assetId: compactUuidSchema }).strict().nullable();

/** 图片和视频节点各自保存生成草稿及当前内容来源。 */
export const canvasNodeSchema = z.discriminatedUnion("nodeType", [
  z
    .object({
      ...nodeBase,
      nodeType: z.literal("image"),
      config: z
        .object({
          title,
          content: mediaContent,
          generation: canvasImageGenerationSchema.nullable(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...nodeBase,
      nodeType: z.literal("text"),
      config: z
        .object({
          title,
          content: z
            .object({ text: z.string().max(32_000) })
            .strict()
            .nullable(),
          generation: z.null(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...nodeBase,
      nodeType: z.literal("video"),
      config: z
        .object({
          title,
          content: mediaContent,
          generation: canvasVideoGenerationSchema.nullable(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...nodeBase,
      nodeType: z.literal("audio"),
      config: z.object({ title, content: mediaContent, generation: z.null() }).strict(),
    })
    .strict(),
]);
export type CanvasNode = z.infer<typeof canvasNodeSchema>;
export type CanvasImageNode = Extract<CanvasNode, { nodeType: "image" }>;
export type CanvasVideoNode = Extract<CanvasNode, { nodeType: "video" }>;

/** 连线、引用卡片及提示词标签共享的关系身份，顺序独立于布局。 */
export const canvasReferenceSchema = z
  .object({
    id: compactUuidSchema,
    targetNodeId: compactUuidSchema,
    source: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("node-output"), nodeId: compactUuidSchema }).strict(),
      z.object({ kind: z.literal("asset"), assetId: compactUuidSchema }).strict(),
      z.object({ kind: z.literal("result"), resultId: compactUuidSchema }).strict(),
    ]),
    usage: z.enum(["input-image", "first-frame"]),
    order: z.number().int().nonnegative().max(500),
  })
  .strict();
export type CanvasReference = z.infer<typeof canvasReferenceSchema>;

/** 合并定义只检查结构，不要求模型或当前图片完整，允许保存未完成草稿。 */
export const canvasDefinitionSchema = z
  .object({
    nodes: z.array(canvasNodeSchema).max(200),
    references: z.array(canvasReferenceSchema).max(500),
  })
  .strict()
  .superRefine((definition, context) => {
    const error = (message: string) => context.addIssue({ code: "custom", message });
    const nodes = new Map(definition.nodes.map((node) => [node.nodeId, node]));
    if (nodes.size !== definition.nodes.length) error("节点 ID 不能重复。");
    const references = new Map(definition.references.map((reference) => [reference.id, reference]));
    if (references.size !== definition.references.length) error("引用 ID 不能重复。");
    const orders = new Set<string>();
    const firstFrameTargets = new Set<string>();
    const dependencies = new Map<string, string[]>();
    for (const reference of definition.references) {
      const targetType = nodes.get(reference.targetNodeId)?.nodeType;
      if (reference.usage === "input-image" && targetType !== "image")
        error("图片引用目标必须是本画布图片节点。");
      if (reference.usage === "first-frame") {
        if (targetType !== "video" || firstFrameTargets.has(reference.targetNodeId))
          error("首帧引用必须指向视频节点，每个视频节点最多一项。");
        firstFrameTargets.add(reference.targetNodeId);
      }
      const order = `${reference.targetNodeId}:${reference.order}`;
      if (orders.has(order)) error("同一目标的引用顺序不能重复。");
      orders.add(order);
      if (reference.source.kind === "node-output") {
        if (nodes.get(reference.source.nodeId)?.nodeType !== "image")
          error("图片引用来源必须是本画布图片节点。");
        const targets = dependencies.get(reference.source.nodeId) ?? [];
        targets.push(reference.targetNodeId);
        dependencies.set(reference.source.nodeId, targets);
      }
    }
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const visit = (id: string): boolean => {
      if (visiting.has(id)) return false;
      if (visited.has(id)) return true;
      visiting.add(id);
      for (const target of dependencies.get(id) ?? []) if (!visit(target)) return false;
      visiting.delete(id);
      visited.add(id);
      return true;
    };
    if ([...nodes.keys()].some((id) => !visit(id))) error("图片引用不能自连或形成环路。");
    for (const node of definition.nodes) {
      if (node.config.content !== null && node.selectedResultId !== null)
        error("本地内容与候选选择只能有一个生效来源。");
      if (node.nodeType !== "image" || !node.config.generation) continue;
      for (const segment of node.config.generation.prompt.segments) {
        if (
          segment.type === "reference" &&
          references.get(segment.referenceId)?.targetNodeId !== node.nodeId
        )
          error("提示词引用标签必须属于当前目标节点。");
      }
    }
  });
export type CanvasDefinition = z.infer<typeof canvasDefinitionSchema>;

const legacyCanvasViewportSchema = z
  .object({ x: z.number().finite(), y: z.number().finite(), zoom: z.number().min(0.1).max(4) })
  .strict();

/** 布局容器不属于业务节点；独立版本允许执行时移动与分组，不持久化视口。 */
export const canvasLayoutSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    positions: z.record(
      compactUuidSchema,
      z
        .object({
          x: z.number().finite(),
          y: z.number().finite(),
          groupId: compactUuidSchema.optional(),
        })
        .strict(),
    ),
    groups: z
      .array(
        z
          .object({
            id: compactUuidSchema,
            title,
            x: z.number().finite(),
            y: z.number().finite(),
            width: z.number().positive().max(100_000),
            height: z.number().positive().max(100_000),
          })
          .strict(),
      )
      .max(200),
    // 兼容已有布局文件及本地草稿备份；解析后丢弃视口，仅保留版本、位置与分组。
    viewport: legacyCanvasViewportSchema.optional(),
  })
  .strict()
  .superRefine((layout, context) => {
    const ids = new Set(layout.groups.map((group) => group.id));
    if (ids.size !== layout.groups.length)
      context.addIssue({ code: "custom", message: "布局分组 ID 不能重复。" });
    for (const group of layout.groups)
      if (group.id in layout.positions)
        context.addIssue({ code: "custom", message: "布局分组不能使用业务节点身份。" });
    for (const position of Object.values(layout.positions))
      if (position.groupId && !ids.has(position.groupId))
        context.addIssue({ code: "custom", message: "节点所属布局分组不存在。" });
  })
  .transform(({ revision, positions, groups }) => ({ revision, positions, groups }));
export type CanvasLayout = z.infer<typeof canvasLayoutSchema>;

/** 项目现有图片按稳定素材 ID 分页；只返回可用元数据，不搬运图片正文。 */
export const canvasImagePageSchema = z
  .object({
    images: z.array(videoAssetSchema),
    nextCursor: compactUuidSchema.nullable(),
  })
  .strict();
export const canvasImageQuerySchema = z
  .object({
    cursor: compactUuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(50).default(24),
    mediaType: imageMediaTypeSchema.optional(),
  })
  .strict();
export type CanvasImageQuery = z.infer<typeof canvasImageQuerySchema>;

/** 随当前媒体返回所选批次的模型快照和同轮结果。 */
export const canvasMediaGroupSchema = z
  .object({
    executionId: compactUuidSchema,
    model: canvasExecutionModelSnapshotSchema,
    results: z.array(canvasExecutionResultSchema),
  })
  .strict();
export type CanvasMediaGroup = z.infer<typeof canvasMediaGroupSchema>;
export const canvasImageGroupSchema = canvasMediaGroupSchema;
export type CanvasImageGroup = CanvasMediaGroup;

/** 按定义解析当前媒体和选中批次，文件缺失通过不可用字段报告。 */
export const canvasWorkflowSchema = z
  .object({
    workflowId: compactUuidSchema,
    projectId: compactUuidSchema,
    definitionRevision: z.number().int().positive(),
    definition: canvasDefinitionSchema,
    currentImages: z.record(compactUuidSchema, videoAssetSchema),
    imageGroups: z.record(compactUuidSchema, canvasMediaGroupSchema),
    currentVideos: z.record(compactUuidSchema, videoAssetSchema),
    videoGroups: z.record(compactUuidSchema, canvasMediaGroupSchema),
    referenceImages: z.record(compactUuidSchema, videoAssetSchema),
    unavailableReferenceIds: z.array(compactUuidSchema),
    summary: canvasExecutionSummarySchema.nullable(),
    latestExecutions: z.array(canvasExecutionSummarySchema),
    unavailableNodeIds: z.array(compactUuidSchema),
    lockedNodeIds: z.array(compactUuidSchema),
    lockedReferenceIds: z.array(compactUuidSchema),
  })
  .strict();
export type CanvasWorkflow = z.infer<typeof canvasWorkflowSchema>;
export const saveCanvasDefinitionRequestSchema = z
  .object({ expectedRevision: z.number().int().positive(), definition: canvasDefinitionSchema })
  .strict();
export const saveCanvasLayoutRequestSchema = z
  .object({ expectedRevision: z.number().int().nonnegative(), layout: canvasLayoutSchema })
  .strict();

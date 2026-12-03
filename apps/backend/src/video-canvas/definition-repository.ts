import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  canvasDefinitionSchema,
  canvasNodeSchema,
  canvasReferenceSchema,
  type CanvasDefinition,
  type CanvasExecution,
  type CanvasNode,
} from "@meerkat/protocol";
import type { MeerkatDatabase } from "../storage/database.js";
import { workflowVideoNodeTable, workflowVideoTable } from "../storage/schema.js";
import { ApiServiceError } from "../server/errors.js";
import { assertCanvasBudget, readCanvasYaml, writeCanvasYaml } from "./yaml.js";

const orchestrationSchema = z
  .object({
    format: z.literal("meerkat.video-orchestration"),
    version: z.literal(1),
    references: z.array(canvasReferenceSchema).max(500),
  })
  .strict();
/** 当前创作定义与并发版本的读取快照，不包含执行输入或历史正文。 */
export interface CanvasDefinitionRecord {
  workflowId: string;
  projectId: string;
  definitionRevision: number;
  definition: CanvasDefinition;
}

/** 编排和节点共用定义版本与同步事务；损坏记录拒绝读取，不重建或丢弃内容。 */
export class CanvasDefinitionRepository {
  public constructor(private readonly database: MeerkatDatabase) {}

  /** 查询项目工作流；只有显式初始化才写入，不将读取失败当成不存在。 */
  public find(projectId: string): CanvasDefinitionRecord | null {
    const row = this.database.orm
      .select()
      .from(workflowVideoTable)
      .where(eq(workflowVideoTable.projectId, projectId))
      .get();
    if (!row) return null;
    try {
      const orchestration = readCanvasYaml(row.orchestrationYaml, orchestrationSchema, 384 * 1024);
      const nodes = this.database.orm
        .select()
        .from(workflowVideoNodeTable)
        .where(eq(workflowVideoNodeTable.workflowId, row.id))
        .all()
        .map((node) =>
          canvasNodeSchema.parse({
            nodeId: node.nodeId,
            nodeType: node.nodeType,
            config: JSON.parse(node.config) as unknown,
            selectedResultId: node.selectedResultId,
          }),
        );
      const definition = canvasDefinitionSchema.parse({
        nodes,
        references: orchestration.references,
      });
      return {
        workflowId: row.id,
        projectId,
        definitionRevision: row.definitionRevision,
        definition,
      };
    } catch {
      throw new ApiServiceError(
        "STORAGE_CONSISTENCY_ERROR",
        "画布创作定义已损坏，未执行任何覆盖或生成。",
      );
    }
  }

  /** 原子初始化每项目唯一工作流；空定义可编辑，不自动生成或创建 Session。 */
  public initialize(projectId: string): CanvasDefinitionRecord {
    return this.database.client.transaction(() => {
      const existing = this.find(projectId);
      if (existing) return existing;
      const now = Date.now();
      const workflowId = randomUUID().replaceAll("-", "");
      this.database.orm
        .insert(workflowVideoTable)
        .values({
          id: workflowId,
          projectId,
          orchestrationYaml: writeCanvasYaml({
            format: "meerkat.video-orchestration",
            version: 1,
            references: [],
          }),
          definitionRevision: 1,
          status: "idle",
          createdAt: now,
          updatedAt: now,
        })
        .run();
      return {
        workflowId,
        projectId,
        definitionRevision: 1,
        definition: { nodes: [], references: [] },
      };
    })();
  }

  /** 检查保存并发版本；所有调用须位于项目互斥和最终写入事务内。 */
  public require(projectId: string, revision?: number): CanvasDefinitionRecord {
    const value = this.find(projectId);
    if (!value) throw new ApiServiceError("CANVAS_NOT_FOUND", "该项目尚未初始化画布。");
    if (revision !== undefined && value.definitionRevision !== revision)
      throw new ApiServiceError(
        "CANVAS_CONFLICT",
        "画布已被其他操作修改，本地草稿已保留，请重新加载后合并。",
      );
    return value;
  }

  /** 以完整定义事务更新节点及编排；不写执行历史，删除节点不级联删除候选。 */
  public save(
    projectId: string,
    revision: number,
    input: CanvasDefinition,
    validate: (previous: CanvasDefinitionRecord, next: CanvasDefinition) => void,
  ): CanvasDefinitionRecord {
    const definition = canvasDefinitionSchema.parse(input);
    assertCanvasBudget(definition, 384 * 1024);
    for (const node of definition.nodes) {
      assertCanvasBudget(node, 128 * 1024);
      if (node.nodeType !== "image" && node.nodeType !== "video")
        throw new ApiServiceError("INVALID_REQUEST", "画布支持保存图片和视频节点。");
    }
    return this.database.client.transaction(() => {
      const previous = this.require(projectId, revision);
      validate(previous, definition);
      const now = Date.now();
      const ids = new Set(definition.nodes.map((node) => node.nodeId));
      for (const node of previous.definition.nodes)
        if (!ids.has(node.nodeId))
          this.database.orm
            .delete(workflowVideoNodeTable)
            .where(
              and(
                eq(workflowVideoNodeTable.workflowId, previous.workflowId),
                eq(workflowVideoNodeTable.nodeId, node.nodeId),
              ),
            )
            .run();
      for (const node of definition.nodes) {
        if (
          JSON.stringify(previous.definition.nodes.find((item) => item.nodeId === node.nodeId)) !==
          JSON.stringify(node)
        )
          this.writeNode(previous.workflowId, node, now);
      }
      this.database.orm
        .update(workflowVideoTable)
        .set({
          orchestrationYaml: writeCanvasYaml({
            format: "meerkat.video-orchestration",
            version: 1,
            references: definition.references,
          }),
          definitionRevision: revision + 1,
          updatedAt: now,
        })
        .where(eq(workflowVideoTable.id, previous.workflowId))
        .run();
      return { ...previous, definitionRevision: revision + 1, definition };
    })();
  }

  /**
   * 在首次结果收口事务中选择本轮首个可用媒体，保留最新提示词及其他节点编辑。
   * 已结束观察的迟到结果及已删除节点不更新；调用方须持有项目互斥与结果事务。
   */
  public selectGeneratedMedia(execution: CanvasExecution): void {
    if (execution.action === "optimize-prompt" || execution.closedAt !== null) return;
    const result = execution.results.find((item) => item.status === "available");
    if (!result) return;
    const workflow = this.database.orm
      .select({ projectId: workflowVideoTable.projectId })
      .from(workflowVideoTable)
      .where(eq(workflowVideoTable.id, execution.workflowId))
      .get();
    if (!workflow) return;
    const current = this.require(workflow.projectId);
    const node = current.definition.nodes.find((item) => item.nodeId === execution.nodeId);
    const type = execution.action === "generate-video" ? "video" : "image";
    if (node?.nodeType !== type) return;
    node.config.content = null;
    node.selectedResultId = result.id;
    // 这是持有执行锁的结果发布写入，复用定义事务但不走用户编辑锁校验。
    this.save(current.projectId, current.definitionRevision, current.definition, () => undefined);
  }

  private writeNode(workflowId: string, node: CanvasNode, now: number): void {
    const values = {
      nodeType: node.nodeType,
      config: JSON.stringify(node.config),
      selectedResultId: node.selectedResultId,
      updatedAt: now,
    };
    this.database.orm
      .insert(workflowVideoNodeTable)
      .values({ workflowId, nodeId: node.nodeId, createdAt: now, ...values })
      .onConflictDoUpdate({
        target: [workflowVideoNodeTable.workflowId, workflowVideoNodeTable.nodeId],
        set: values,
      })
      .run();
  }
}

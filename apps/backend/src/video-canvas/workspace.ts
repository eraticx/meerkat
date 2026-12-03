import { randomUUID } from "node:crypto";
import {
  canvasMediaResultContentSchema,
  canvasWorkflowSchema,
  imageMediaTypeSchema,
  type CanvasDefinition,
  type CanvasExecution,
  type CanvasMediaGroup,
  type CanvasLayout,
  type CanvasWorkflow,
  type VideoAsset,
  type CanvasExecutionQuery,
  canvasExecutionSummarySchema,
  type CanvasImageQuery,
} from "@meerkat/protocol";
import type { MeerkatDatabase } from "../storage/database.js";
import type { ProjectService } from "../project/service.js";
import { VideoAssetStore } from "../project/video-asset-store.js";
import { ApiServiceError } from "../server/errors.js";
import {
  CanvasDefinitionRepository,
  type CanvasDefinitionRecord,
} from "./definition-repository.js";
import { CanvasExecutionRepository } from "./execution-repository.js";
import { CanvasLayoutStore } from "./layout-store.js";
import { assertCanvasUnlocked, canvasLocks } from "./locks.js";
import {
  currentMediaAssetId,
  readCanvasImage,
  referenceImageAssetId,
  validateCanvasContent,
  validateCanvasMedia,
} from "./content.js";
import {
  decodeCanvasPromptCandidate,
  normalizeCanvasPromptCandidate,
} from "./prompt-references.js";

/** 项目画布的定义、当前内容和只读投影；模型执行由独立协调器持有。 */
export class CanvasWorkspace {
  public readonly definitions: CanvasDefinitionRepository;
  public readonly records: CanvasExecutionRepository;
  public readonly assets = new VideoAssetStore();
  private readonly layouts = new CanvasLayoutStore();

  public constructor(
    database: MeerkatDatabase,
    public readonly projects: ProjectService,
  ) {
    this.definitions = new CanvasDefinitionRepository(database);
    this.records = new CanvasExecutionRepository(database, (execution) =>
      this.definitions.selectGeneratedMedia(execution),
    );
    projects.access.configureCanvas({
      occupied: (projectId) => {
        const value = this.definitions.find(projectId);
        return value ? this.records.occupied(value.workflowId) : false;
      },
      hasData: (projectId) => this.definitions.find(projectId) !== null,
      validate: async (projectId, root) => {
        const value = this.definitions.find(projectId);
        if (!value) return;
        await validateCanvasContent(
          this.records,
          this.assets,
          value.workflowId,
          root,
          value.definition,
        );
        for (const { content, action } of this.records.mediaContents(value.workflowId)) {
          const { assetId } = canvasMediaResultContentSchema.parse(JSON.parse(content) as unknown);
          await validateCanvasMedia(
            this.assets,
            root,
            assetId,
            action === "generate-video" ? "video" : "image",
          );
        }
      },
    });
  }

  /** 业务修改只允许活动视频项目；归档不影响后台发布原执行结果。 */
  public assertProject(projectId: string, mutable = false): void {
    const project = this.projects.getProject(projectId);
    if (project.type !== "video")
      throw new ApiServiceError("INVALID_REQUEST", "画布仅适用于视频创作项目。");
    if (mutable && project.archived)
      throw new ApiServiceError("INVALID_REQUEST", "项目已归档，请先恢复后编辑或生成。");
  }

  /** 显式初始化唯一工作流，保留空定义，不创建初始付费执行。 */
  public async open(projectId: string): Promise<CanvasWorkflow> {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId, true);
      await this.projects.resolveProjectRoot(projectId);
      this.definitions.initialize(projectId);
      return this.view(projectId);
    });
  }

  /** 读取完整定义及只读投影；不发模型请求，不根据媒体重建丢失定义。 */
  public async read(projectId: string): Promise<CanvasWorkflow> {
    return this.projects.access.use(projectId, () => this.view(projectId));
  }

  /** 对新内容检查实际文件，最终事务再次检查版本、业务锁与节点身份。 */
  public async save(
    projectId: string,
    revision: number,
    definition: CanvasDefinition,
  ): Promise<CanvasWorkflow> {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId, true);
      const previous = this.definitions.require(projectId, revision);
      const root = await this.projects.resolveProjectRoot(projectId);
      await this.validateChanges(previous, definition, root);
      this.saveChecked(projectId, revision, definition);
      return this.view(projectId);
    });
  }

  /** 图片节点导入当前图，视频节点导入 PNG 首帧。按预期版本和锁保护定义。 */
  public async importImage(
    projectId: string,
    nodeId: string,
    revision: number,
    fileName: string,
    mediaType: string,
    data: Buffer,
  ): Promise<CanvasWorkflow> {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId, true);
      const value = this.definitions.require(projectId, revision);
      const node = value.definition.nodes.find((item) => item.nodeId === nodeId);
      if (node?.nodeType !== "image" && node?.nodeType !== "video")
        throw new ApiServiceError("INVALID_REQUEST", "请先保存要导入图片的节点。");
      if (canvasLocks(value.definition, this.records.active(value.workflowId)).nodeIds.has(nodeId))
        throw new ApiServiceError("CANVAS_BUSY", "该节点正被执行使用，暂不能导入图片。");
      if (node.nodeType === "video" && mediaType !== "image/png")
        throw new ApiServiceError("INVALID_REQUEST", "视频首帧仅支持 PNG 图片。");
      if (!imageMediaTypeSchema.safeParse(mediaType).success)
        throw new ApiServiceError("INVALID_REQUEST", "仅支持 PNG、JPEG、WebP 或 GIF 图片导入。");
      const asset = await this.assets.put(
        await this.projects.resolveProjectRoot(projectId),
        fileName,
        mediaType,
        data,
      );
      const definition = structuredClone(value.definition);
      const target = definition.nodes.find((item) => item.nodeId === nodeId);
      if (target?.nodeType === "image") {
        target.config.content = { assetId: asset.id };
        target.selectedResultId = null;
      } else {
        const firstFrame = definition.references.find(
          (ref) => ref.targetNodeId === nodeId && ref.usage === "first-frame",
        );
        if (firstFrame) firstFrame.source = { kind: "asset", assetId: asset.id };
        else
          definition.references.push({
            id: randomUUID().replaceAll("-", ""),
            targetNodeId: nodeId,
            source: { kind: "asset", assetId: asset.id },
            usage: "first-frame",
            order: 0,
          });
      }
      this.saveChecked(projectId, revision, definition);
      return this.view(projectId);
    });
  }

  /** 显式应用原节点文本候选，只改提示词；重新校验版本、锁与现存引用，不自动生成。 */
  public async applyPrompt(
    projectId: string,
    nodeId: string,
    resultId: string,
    revision: number,
  ): Promise<CanvasWorkflow> {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId, true);
      const value = this.definitions.require(projectId, revision);
      const record = this.records.result(resultId);
      if (
        !record ||
        record.execution.workflowId !== value.workflowId ||
        record.execution.nodeId !== nodeId ||
        record.execution.action !== "optimize-prompt" ||
        record.result.status !== "available" ||
        !record.result.content
      )
        throw new ApiServiceError("INVALID_REQUEST", "请选择当前节点已发布的提示词优化候选。");
      const definition = structuredClone(value.definition);
      const node = definition.nodes.find((item) => item.nodeId === nodeId);
      if (node?.nodeType !== "image" || !node.config.generation)
        throw new ApiServiceError("INVALID_REQUEST", "目标图片节点已不存在或没有生成草稿。");
      try {
        node.config.generation.prompt = decodeCanvasPromptCandidate(
          record.result.content,
          new Set(
            definition.references
              .filter((reference) => reference.targetNodeId === nodeId)
              .map((reference) => reference.id),
          ),
        );
      } catch {
        throw new ApiServiceError(
          "INVALID_REQUEST",
          "该文本候选包含已失效引用或无效内容，未应用草稿。",
        );
      }
      this.saveChecked(projectId, revision, definition);
      return this.view(projectId);
    });
  }

  /** 独立布局读写可在生成时进行，但保存仍检查布局版本及项目目录。 */
  public async layout(projectId: string): Promise<CanvasLayout> {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId);
      return this.layouts.read(await this.projects.resolveProjectRoot(projectId));
    });
  }
  /** 按布局自身版本保存，分组身份不得占用业务节点 ID；不受生成业务锁限制。 */
  public async saveLayout(
    projectId: string,
    revision: number,
    layout: CanvasLayout,
  ): Promise<CanvasLayout> {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId, true);
      const nodeIds = new Set(
        this.definitions.require(projectId).definition.nodes.map((node) => node.nodeId),
      );
      if (layout.groups.some((group) => nodeIds.has(group.id)))
        throw new ApiServiceError("INVALID_REQUEST", "布局分组不能使用业务节点身份。");
      return this.layouts.save(await this.projects.resolveProjectRoot(projectId), revision, layout);
    });
  }

  /** 现有图片按稳定身份分页，跳过损坏或非图片素材；选择时再次核验实际文件。 */
  public async imagePage(projectId: string, query: CanvasImageQuery) {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId);
      const root = await this.projects.resolveProjectRoot(projectId);
      const names = (await this.assets.listJsonNames(root, "asset-"))
        .filter((name) => /^asset-[a-f0-9]{32}$/.test(name))
        .map((name) => name.slice(6))
        .filter((id) => !query.cursor || id > query.cursor)
        .sort();
      const images: VideoAsset[] = [];
      for (const id of names) {
        try {
          const image = await this.assets.describe(root, id);
          if (
            imageMediaTypeSchema.safeParse(image.mediaType).success &&
            (!query.mediaType || image.mediaType === query.mediaType)
          )
            images.push(image);
        } catch {
          continue;
        }
        if (images.length > query.limit) break;
      }
      return {
        images: images.slice(0, query.limit),
        nextCursor: images.length > query.limit ? (images[query.limit - 1]?.id ?? null) : null,
      };
    });
  }

  /** 历史列表只投影分页候选元数据，不在列表读取所有图片字节。 */
  public async history(projectId: string, query: CanvasExecutionQuery) {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId);
      const value = this.definitions.require(projectId);
      const page = this.records.list(value.workflowId, query);
      const root = await this.projects.resolveProjectRoot(projectId);
      return {
        ...page,
        executions: await Promise.all(
          page.executions.map((execution) => this.projectExecution(root, execution)),
        ),
      };
    });
  }

  /** 查询原提交身份；不存在与归属冲突分别报告，读取不会重新发送。 */
  public async execution(projectId: string, executionId: string): Promise<CanvasExecution> {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId);
      const value = this.definitions.require(projectId);
      return this.projectExecution(
        await this.projects.resolveProjectRoot(projectId),
        this.records.require(value.workflowId, executionId),
      );
    });
  }

  /** 读取本项目已发布的画布图片或 MP4，浏览器只持有本地素材身份。 */
  public async asset(
    projectId: string,
    assetId: string,
  ): Promise<{ data: Buffer; mediaType: string; fileName: string }> {
    return this.projects.access.use(projectId, async () => {
      this.assertProject(projectId);
      const root = await this.projects.resolveProjectRoot(projectId);
      const metadata = await this.assets.describe(root, assetId);
      const { asset, data } =
        metadata.mediaType === "video/mp4"
          ? await this.assets.getVideo(root, assetId)
          : await readCanvasImage(this.assets, root, assetId);
      return { data, mediaType: asset.mediaType, fileName: asset.fileName };
    });
  }

  private saveChecked(projectId: string, revision: number, definition: CanvasDefinition): void {
    this.assertProject(projectId, true);
    this.definitions.save(projectId, revision, definition, (previous, next) => {
      assertCanvasUnlocked(previous.definition, next, this.records.active(previous.workflowId));
      for (const node of next.nodes) {
        const old = previous.definition.nodes.find((item) => item.nodeId === node.nodeId);
        if (
          (old && old.nodeType !== node.nodeType) ||
          (!old && this.records.hasNode(previous.workflowId, node.nodeId))
        )
          throw new ApiServiceError(
            "CANVAS_CONFLICT",
            "节点类型不可改变，历史节点身份不能重新用作新节点。",
          );
      }
    });
  }

  private async validateChanges(
    previous: CanvasDefinitionRecord,
    next: CanvasDefinition,
    root: string,
  ): Promise<void> {
    for (const node of next.nodes) {
      if (node.nodeType !== "image" && node.nodeType !== "video") continue;
      const old = previous.definition.nodes.find((item) => item.nodeId === node.nodeId);
      if (
        JSON.stringify(old?.config.content) !== JSON.stringify(node.config.content) ||
        old?.selectedResultId !== node.selectedResultId
      ) {
        const id = currentMediaAssetId(this.records, previous.workflowId, node);
        if (id) await validateCanvasMedia(this.assets, root, id, node.nodeType);
      }
    }
    for (const reference of next.references) {
      if (
        JSON.stringify(previous.definition.references.find((item) => item.id === reference.id)) ===
        JSON.stringify(reference)
      )
        continue;
      if (reference.source.kind !== "node-output") {
        const id = referenceImageAssetId(this.records, previous.workflowId, next, reference);
        if (!id) throw new ApiServiceError("INVALID_REQUEST", "引用素材不存在。");
        const { asset } = await readCanvasImage(this.assets, root, id);
        if (reference.usage === "first-frame" && asset.mediaType !== "image/png")
          throw new ApiServiceError("INVALID_REQUEST", "视频首帧仅支持 PNG 图片。");
      }
    }
  }

  private async view(projectId: string): Promise<CanvasWorkflow> {
    this.assertProject(projectId);
    const value = this.definitions.require(projectId);
    const root = await this.projects.resolveProjectRoot(projectId);
    const active = this.records.active(value.workflowId);
    const locks = canvasLocks(value.definition, active);
    const currentImages: Record<string, VideoAsset> = {};
    const imageGroups: Record<string, CanvasMediaGroup> = {};
    const currentVideos: Record<string, VideoAsset> = {};
    const videoGroups: Record<string, CanvasMediaGroup> = {};
    const referenceImages: Record<string, VideoAsset> = {};
    const unavailableNodeIds: string[] = [];
    const unavailableReferenceIds: string[] = [];
    for (const node of value.definition.nodes) {
      if (node.nodeType !== "image" && node.nodeType !== "video") continue;
      const video = node.nodeType === "video";
      try {
        if (node.selectedResultId) {
          const record = this.records.result(node.selectedResultId);
          if (
            record?.execution.workflowId === value.workflowId &&
            record.execution.nodeId === node.nodeId &&
            record.execution.action === (video ? "generate-video" : "generate-image")
          ) {
            const execution = await this.projectExecution(root, record.execution);
            (video ? videoGroups : imageGroups)[node.nodeId] = {
              executionId: execution.executionId,
              model: execution.metadata.model,
              results: execution.results,
            };
          }
        }
        const id = currentMediaAssetId(this.records, value.workflowId, node);
        if (id) {
          const asset = await this.assets.describe(root, id);
          if (
            video
              ? asset.mediaType !== "video/mp4"
              : !imageMediaTypeSchema.safeParse(asset.mediaType).success
          )
            throw new Error("unexpected media type");
          (video ? currentVideos : currentImages)[node.nodeId] = asset;
        }
      } catch {
        unavailableNodeIds.push(node.nodeId);
      }
    }
    for (const reference of value.definition.references) {
      try {
        const id = referenceImageAssetId(
          this.records,
          value.workflowId,
          value.definition,
          reference,
        );
        if (!id) throw new Error("empty input");
        const asset = await this.assets.describe(root, id);
        if (!imageMediaTypeSchema.safeParse(asset.mediaType).success) throw new Error("not image");
        referenceImages[reference.id] = asset;
      } catch {
        unavailableReferenceIds.push(reference.id);
      }
    }
    const latestExecutions = this.records.summaries(value.workflowId);
    const activeSummary = active ? canvasExecutionSummarySchema.strip().parse(active) : null;
    const summary =
      activeSummary ??
      [...latestExecutions].sort(
        (a, b) => b.createdAt - a.createdAt || b.executionId.localeCompare(a.executionId),
      )[0] ??
      null;
    return canvasWorkflowSchema.parse({
      ...value,
      currentImages,
      imageGroups,
      currentVideos,
      videoGroups,
      referenceImages,
      unavailableNodeIds,
      unavailableReferenceIds,
      lockedNodeIds: [...locks.nodeIds],
      lockedReferenceIds: [...locks.referenceIds],
      summary,
      latestExecutions,
    });
  }

  private async projectExecution(
    root: string,
    execution: CanvasExecution,
  ): Promise<CanvasExecution> {
    return {
      ...execution,
      results: await Promise.all(
        execution.results.map(async (result) => {
          if (result.status === "available" && execution.action === "optimize-prompt") {
            try {
              const text = result.content ?? "";
              const ids = [...text.matchAll(/\[\[meerkat-ref:([a-f0-9]{32})\]\]/gu)].map(
                (match) => match[1] ?? "",
              );
              normalizeCanvasPromptCandidate(text, ids);
              return { ...result, available: true };
            } catch {
              return { ...result, available: false };
            }
          }
          if (
            result.status !== "available" ||
            execution.action === "optimize-prompt" ||
            !result.content
          )
            return result;
          try {
            const { assetId } = canvasMediaResultContentSchema.parse(
              JSON.parse(result.content) as unknown,
            );
            const asset = await this.assets.describe(root, assetId);
            return {
              ...result,
              asset,
              available:
                execution.action === "generate-video"
                  ? asset.mediaType === "video/mp4"
                  : imageMediaTypeSchema.safeParse(asset.mediaType).success,
            };
          } catch {
            return { ...result, asset: null, available: false };
          }
        }),
      ),
    };
  }
}

import { randomUUID } from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  canvasMediaResultContentSchema,
  type CanvasCallConclusion,
  type CanvasExecution,
  type CanvasExecutionResultCode,
} from "@meerkat/protocol";
import type { ProjectService } from "../project/service.js";
import type { VideoAssetStore } from "../project/video-asset-store.js";
import type { CanvasExecutionRepository, CanvasStoredResult } from "./execution-repository.js";
import { loadCanvasImage } from "./content.js";
import { normalizeCanvasPromptCandidate } from "./prompt-references.js";

/** 一次返回只分配一次身份；此对象仅在当前进程保留字节，不作为历史输入保存。 */
export interface CanvasResultBatch {
  readonly results: readonly CanvasStoredResult[];
  readonly images: ReadonlyMap<string, ImageContent>;
  readonly resultCode: CanvasExecutionResultCode | null;
  readonly message: string | null;
}

/** 先提交整批结果计划，后写文件，最后按原结论收口，保留部分失败。 */
export class CanvasResultPublisher {
  public constructor(
    private readonly repository: CanvasExecutionRepository,
    private readonly assets: VideoAssetStore,
    private readonly projects: ProjectService,
  ) {}

  /** 从单次规范化返回构造稳定结果身份，不重新排序、去重或追加模型调用。 */
  public prepare(
    execution: CanvasExecution,
    conclusion: CanvasCallConclusion,
    images: readonly ImageContent[],
    candidates: readonly string[],
  ): CanvasResultBatch {
    const resultCode =
      conclusion.status === "completed"
        ? null
        : conclusion.status === "unknown"
          ? "OUTCOME_UNKNOWN"
          : conclusion.status === "cancelled"
            ? "CANCELLED"
            : conclusion.resultCode === "DOWNLOAD_FAILED"
              ? "RESULT_DOWNLOAD_FAILED"
              : conclusion.resultCode === "NO_OUTPUT"
                ? "NO_RESULT"
                : conclusion.resultCode === "UPSTREAM_REJECTED"
                  ? "CALL_FAILED"
                  : conclusion.resultCode;
    const now = Date.now();
    const imageMap = new Map<string, ImageContent>();
    const contents =
      execution.action === "generate-image"
        ? images.map((image) => {
            const assetId = randomUUID().replaceAll("-", "");
            imageMap.set(assetId, image);
            return JSON.stringify({ assetId });
          })
        : [...candidates];
    const results = contents.map((content) => ({
      id: randomUUID().replaceAll("-", ""),
      executionId: execution.executionId,
      content,
      status: "pending" as const,
      createdAt: now,
      finishedAt: null,
    }));
    return { results, images: imageMap, resultCode, message: conclusion.message };
  }

  /** 原子保存调用结论和批次后幂等落盘；入库失败会停止后续文件写入。 */
  public async publish(
    projectId: string,
    root: string,
    execution: CanvasExecution,
    batch: CanvasResultBatch,
  ): Promise<void> {
    await this.projects.access.use(projectId, async () => {
      this.saveBatch(execution.executionId, batch.results, batch.resultCode, batch.message);
      for (const result of batch.results) {
        let status: "available" | "failed" = "available";
        try {
          if (execution.action === "generate-image") {
            const assetId = resultAssetId(result);
            const image = batch.images.get(assetId);
            if (!image) throw new Error("missing image");
            await this.assets.put(
              root,
              this.fileName(result.id, image.mimeType),
              image.mimeType,
              Buffer.from(image.data, "base64"),
              assetId,
            );
            await loadCanvasImage(this.assets, root, assetId);
          }
        } catch {
          status = "failed";
        }
        // 数据库收口失败保留 pending 供恢复，不能把已校验的文件误记为保存失败。
        this.repository.settleResult(result.id, status);
      }
      this.repository.finish(execution.executionId);
    });
  }

  /** 分配并提交视频结果身份，再原子落盘。重启下载沿用已经分配的身份。 */
  public async publishVideo(
    projectId: string,
    root: string,
    execution: CanvasExecution,
    data: Buffer,
  ): Promise<void> {
    await this.projects.access.use(projectId, async () => {
      const current = this.repository.require(execution.workflowId, execution.executionId);
      if (current.metadata.phase === "results-settled") return;
      let result: CanvasStoredResult | undefined = current.results.find(
        (candidate) => candidate.status === "pending",
      );
      if (!result) {
        if (current.metadata.phase === "persisting-results") {
          this.repository.finish(execution.executionId);
          return;
        }
        result = {
          id: randomUUID().replaceAll("-", ""),
          executionId: execution.executionId,
          content: JSON.stringify({ assetId: randomUUID().replaceAll("-", "") }),
          status: "pending",
          createdAt: Date.now(),
          finishedAt: null,
        };
        this.saveBatch(execution.executionId, [result], null, null);
      }
      let status: "available" | "failed" = "available";
      try {
        await this.assets.put(
          root,
          this.fileName(result.id, "video/mp4"),
          "video/mp4",
          data,
          resultAssetId(result),
        );
      } catch {
        status = "failed";
      }
      this.repository.settleResult(result.id, status);
    });
  }

  /** 对账已入库批次。MP4 字节尚未写入时返回 false，允许调用方续查原任务。 */
  public async recover(
    projectId: string,
    root: string,
    execution: CanvasExecution,
  ): Promise<boolean> {
    return this.projects.access.use(projectId, async () => {
      for (const result of execution.results.filter((item) => item.status === "pending")) {
        let status: "available" | "failed" = "available";
        try {
          if (execution.action === "generate-image") {
            const assetId = resultAssetId(result);
            await this.assets.recoverImage(root, assetId, this.fileName(result.id, "image/png"));
            await loadCanvasImage(this.assets, root, assetId);
          } else if (execution.action === "generate-video") {
            const asset = await this.assets.recoverVideo(
              root,
              resultAssetId(result),
              this.fileName(result.id, "video/mp4"),
            );
            if (!asset) return false;
          } else {
            const text = result.content ?? "";
            const ids = [...text.matchAll(/\[\[meerkat-ref:([a-f0-9]{32})\]\]/gu)].map(
              (match) => match[1] ?? "",
            );
            normalizeCanvasPromptCandidate(text, ids);
          }
        } catch {
          status = "failed";
        }
        this.repository.settleResult(result.id, status);
      }
      this.repository.finish(execution.executionId);
      return true;
    });
  }

  private saveBatch(
    id: string,
    results: readonly CanvasStoredResult[],
    code: CanvasExecutionResultCode | null,
    message: string | null,
  ): void {
    // 恢复或重试本地事务时继续使用原结果身份。
    for (let attempt = 0; ; attempt++) {
      try {
        this.repository.saveBatch(id, results, code, message);
        return;
      } catch (error) {
        if (attempt === 2) throw error;
      }
    }
  }

  private fileName(resultId: string, mediaType: string): string {
    const extension =
      mediaType === "video/mp4"
        ? "mp4"
        : mediaType === "image/jpeg"
          ? "jpg"
          : mediaType === "image/webp"
            ? "webp"
            : mediaType === "image/gif"
              ? "gif"
              : "png";
    return `generated-${resultId}.${extension}`;
  }
}

function resultAssetId(result: CanvasStoredResult): string {
  return canvasMediaResultContentSchema.parse(JSON.parse(result.content ?? "") as unknown).assetId;
}

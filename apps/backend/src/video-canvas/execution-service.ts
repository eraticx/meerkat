import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
  CanvasExecution,
  CanvasExecutionResultCode,
  SubmitCanvasExecutionRequest,
} from "@meerkat/protocol";
import type { ModelProviderService } from "../model/configure.js";
import { ApiServiceError } from "../server/errors.js";
import { getLogger } from "../logging.js";
import { IMAGE_GENERATION_TIMEOUT_MS, VideoProviderError } from "@meerkat/model-providers";
import { CanvasImageModelService } from "./image-model-service.js";
import { CanvasPromptOptimizer } from "./prompt-optimizer.js";
import { CanvasResultPublisher } from "./result-publisher.js";
import { prepareCanvasAction, type PreparedCanvasAction } from "./prepare-action.js";
import {
  CANVAS_VIDEO_OBSERVATION_MS,
  CanvasVideoModelService,
  type CanvasVideoTask,
  type PreparedCanvasVideoCall,
} from "./video-model-service.js";
import type { CanvasWorkspace } from "./workspace.js";

const log = getLogger("canvas.execution");
const videoLog = getLogger("canvas.video");

/** 按项目接收单项操作，后台发布结果；断开页面不取消已接收执行，也不自动重试。 */
export class CanvasExecutionService {
  private readonly images: CanvasImageModelService;
  private readonly videos: CanvasVideoModelService;
  private readonly prompts: CanvasPromptOptimizer;
  private readonly publisher: CanvasResultPublisher;
  private readonly jobs = new Map<string, { task: Promise<void>; controller: AbortController }>();
  private closing = false;

  public constructor(
    private readonly workspace: CanvasWorkspace,
    providers: ModelProviderService,
    runtime: ModelRuntime,
  ) {
    this.images = new CanvasImageModelService(runtime, providers);
    this.videos = new CanvasVideoModelService(providers);
    this.prompts = new CanvasPromptOptimizer(providers);
    this.publisher = new CanvasResultPublisher(
      workspace.records,
      workspace.assets,
      workspace.projects,
    );
  }

  /**
   * 幂等接收指定身份；重复 ID 先返回原记录，不比较当前版本、不重读模型或再次生成。
   * 新执行在同一事务内检查版本和槽，捕获的客户端与 metadata.model 使用同一次配置读取。
   */
  public async submit(
    projectId: string,
    input: SubmitCanvasExecutionRequest,
  ): Promise<CanvasExecution> {
    return this.workspace.projects.access.use(projectId, async () => {
      this.workspace.assertProject(projectId);
      const value = this.workspace.definitions.require(projectId);
      if (value.workflowId !== input.workflowId)
        throw new ApiServiceError("CANVAS_EXECUTION_CONFLICT", "提交身份与项目画布不一致。");
      const original = this.workspace.records.get(input.executionId);
      if (original) {
        if (
          original.workflowId !== input.workflowId ||
          original.nodeId !== input.nodeId ||
          original.action !== input.action
        )
          throw new ApiServiceError(
            "CANVAS_EXECUTION_CONFLICT",
            "相同执行 ID 不能改为其他画布、节点或操作。",
          );
        return original;
      }
      if (this.closing)
        throw new ApiServiceError("CANVAS_BUSY", "Backend 正在关闭，本次执行未接收。");
      this.workspace.assertProject(projectId, true);
      this.workspace.definitions.require(projectId, input.expectedRevision);
      if (this.workspace.records.active(value.workflowId))
        throw new ApiServiceError("CANVAS_BUSY", "项目已有活动执行；未知执行须先显式结束观察。");
      const root = await this.workspace.projects.resolveProjectRoot(projectId);
      const prepared = await prepareCanvasAction(
        this.workspace,
        this.images,
        this.prompts,
        this.videos,
        value,
        root,
        input.nodeId,
        input.action,
      );
      let execution: CanvasExecution;
      try {
        execution = this.workspace.records.accept(input, prepared.call.model, () => {
          this.workspace.assertProject(projectId, true);
          this.workspace.definitions.require(projectId, input.expectedRevision);
        });
      } catch (error) {
        // 此约束失败时接收事务已回滚，后台仍未发起生成。
        if (
          input.action === "generate-video" &&
          error instanceof Error &&
          "code" in error &&
          error.code === "SQLITE_CONSTRAINT_CHECK" &&
          error.message === "CHECK constraint failed: workflow_node_execution_action_check"
        ) {
          throw new ApiServiceError(
            "CANVAS_SCHEMA_OUTDATED",
            "当前数据库需要应用视频画布迁移。请使用包含该迁移的 Backend 版本重启后再提交。",
          );
        }
        throw error;
      }
      // 延后开始让 accepted 可以取消。调度只消费已捕获上下文。
      this.schedule(projectId, execution.executionId, (signal) =>
        this.run(projectId, root, execution, prepared, signal),
      );
      return execution;
    });
  }

  /** 取消只适用于未提交执行；未知执行结束观察只释放槽，不改变结果事实或目录使用权。 */
  public async closeObservation(
    projectId: string,
    executionId: string,
    cancel: boolean,
  ): Promise<CanvasExecution> {
    return this.workspace.projects.access.use(projectId, () => {
      this.workspace.assertProject(projectId);
      const value = this.workspace.definitions.require(projectId);
      const execution = this.workspace.records.require(value.workflowId, executionId);
      if (execution.closedAt !== null) return execution;
      if (execution.results.some((result) => result.status === "pending"))
        throw new ApiServiceError("CANVAS_BUSY", "候选仍在保存，请等待处理结束后关闭观察。");
      if (cancel) {
        if (execution.status !== "accepted")
          throw new ApiServiceError("CANVAS_BUSY", "请求已开始提交，不能按未提交取消处理。");
        this.workspace.records.terminate(
          executionId,
          "cancelled",
          "CANCELLED",
          "请求尚未发送，已取消。",
          true,
        );
      } else {
        if (execution.status !== "unknown")
          throw new ApiServiceError("CANVAS_BUSY", "仅结果未知的执行可以结束观察。");
        this.workspace.records.terminate(
          executionId,
          "unknown",
          "OUTCOME_UNKNOWN",
          "已结束观察，原执行结果仍无法确认；迟到结果只会进入原历史。",
          true,
        );
      }
      return this.workspace.records.require(value.workflowId, executionId);
    });
  }

  /** 恢复本地批次并调度已知视频任务的续查。未发出的 accepted 执行在启动时取消。 */
  public async recover(): Promise<void> {
    for (const execution of this.workspace.records.recoverable()) {
      const project = this.workspace.projects
        .listProjects()
        .find(
          (item) => this.workspace.definitions.find(item.id)?.workflowId === execution.workflowId,
        );
      if (!project)
        throw new ApiServiceError(
          "STORAGE_CONSISTENCY_ERROR",
          "执行历史的项目归属已损坏，停止恢复。",
        );
      if (execution.action === "generate-video" && execution.status !== "accepted")
        await this.recoverVideo(project.id, execution);
      else if (
        execution.metadata.phase === "persisting-results" ||
        execution.results.some((result) => result.status === "pending")
      )
        await this.publisher.recover(project.id, project.rootPath, execution);
      else if (execution.status === "accepted")
        this.workspace.records.terminate(
          execution.executionId,
          "cancelled",
          "NOT_SUBMITTED",
          "Backend 重启前请求尚未提交，未重新发送。",
          true,
        );
      else if (["submitting", "running"].includes(execution.status))
        this.workspace.records.terminate(
          execution.executionId,
          "unknown",
          "OUTCOME_UNKNOWN",
          "Backend 重启后无法确认原调用结果，请查询或明确结束观察。",
          false,
        );
    }
  }

  /** 关闭时中止当前传输并处理已有返回；不关闭数据库前遗留写入中的后台任务。 */
  public async close(): Promise<void> {
    this.closing = true;
    for (const job of this.jobs.values()) job.controller.abort();
    await Promise.allSettled([...this.jobs.values()].map((job) => job.task));
  }

  /** 两类后台任务都持有原项目目录，关停时等待已开始的本地写入。 */
  private schedule(
    projectId: string,
    executionId: string,
    run: (signal: AbortSignal) => Promise<void>,
  ): void {
    const release = this.workspace.projects.access.retainDirectory(projectId);
    const controller = new AbortController();
    const task = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => run(controller.signal))
      .catch((error: unknown) =>
        log.error("Canvas operation processing failed", {
          executionId,
          stage: "execution",
          errorCode: error instanceof ApiServiceError ? error.code : undefined,
        }),
      )
      .finally(() => {
        release();
        this.jobs.delete(executionId);
      });
    this.jobs.set(executionId, { task, controller });
  }

  private async run(
    projectId: string,
    root: string,
    execution: CanvasExecution,
    prepared: PreparedCanvasAction,
    signal: AbortSignal,
  ): Promise<void> {
    const began = await this.workspace.projects.access.use(projectId, () => {
      const current = this.workspace.records.get(execution.executionId);
      if (current?.status !== "accepted" || current.closedAt !== null) return false;
      if (
        signal.aborted ||
        this.closing ||
        this.workspace.projects.getProject(projectId).archived
      ) {
        this.workspace.records.terminate(
          execution.executionId,
          "cancelled",
          "NOT_SUBMITTED",
          "请求尚未提交，项目已归档或 Backend 正在关闭；未发送生成请求。",
          true,
        );
        return false;
      }
      if (!this.workspace.records.begin(execution.executionId)) return false;
      if (prepared.action !== "generate-video")
        this.workspace.records.running(execution.executionId);
      return true;
    });
    if (!began) return;
    if (prepared.action === "generate-video") {
      await this.submitVideo(projectId, root, execution, prepared.call, signal);
      return;
    }
    // 即使适配器未及时结束传输，也先保留未知事实；原任务继续持有目录，迟到结果只归原历史。
    const deadline = setTimeout(
      () => {
        void this.workspace.projects.access
          .use(projectId, () => {
            const current = this.workspace.records.get(execution.executionId);
            if (
              current &&
              current.closedAt === null &&
              !current.metadata.phase &&
              ["submitting", "running"].includes(current.status)
            )
              this.workspace.records.terminate(
                execution.executionId,
                "unknown",
                "OUTCOME_UNKNOWN",
                "等待调用结果超时，原调用仍可能返回；请查询或明确结束观察。",
                false,
              );
          })
          .catch((error: unknown) =>
            log.error("Canvas observation deadline failed", {
              executionId: execution.executionId,
              errorCode: error instanceof ApiServiceError ? error.code : undefined,
            }),
          );
      },
      (prepared.action === "generate-image" ? IMAGE_GENERATION_TIMEOUT_MS : 120_000) + 1_000,
    );
    deadline.unref();
    try {
      const returned =
        prepared.action === "generate-image"
          ? await this.images.executeCall(prepared.call, { signal })
          : await this.prompts.executeCall(prepared.call, { signal });
      const batch = this.publisher.prepare(
        execution,
        returned.conclusion,
        "images" in returned ? returned.images : [],
        "candidates" in returned ? returned.candidates : [],
      );
      await this.publisher.publish(projectId, root, execution, batch);
    } catch (error) {
      await this.workspace.projects.access.use(projectId, () => {
        const current = this.workspace.records.get(execution.executionId);
        if (current?.metadata.phase === "persisting-results") return;
        if (
          error instanceof ApiServiceError &&
          ["MODEL_REQUEST_FAILED", "MODEL_NOT_FOUND"].includes(error.code)
        )
          this.workspace.records.terminate(
            execution.executionId,
            "failed",
            "NOT_SUBMITTED",
            "本地准备失败，图片请求尚未发送。",
            true,
          );
        else
          this.workspace.records.terminate(
            execution.executionId,
            "unknown",
            "OUTCOME_UNKNOWN",
            "原调用或结果保存未能确认，请查询原执行，不要重复提交。",
            current?.closedAt !== null,
          );
      });
    } finally {
      clearTimeout(deadline);
    }
  }

  /** 只提交一次。任务身份落盘后才发出第一次查询。 */
  private async submitVideo(
    projectId: string,
    root: string,
    execution: CanvasExecution,
    call: PreparedCanvasVideoCall,
    signal: AbortSignal,
  ): Promise<void> {
    let task: CanvasVideoTask;
    let current: CanvasExecution;
    let receivedReceipt = false;
    try {
      task = await this.videos.submit(call, signal);
      receivedReceipt = true;
      current = await this.workspace.projects.access.use(projectId, () => {
        this.workspace.records.recordVideoTask(execution.executionId, task.receipt);
        return this.workspace.records.require(execution.workflowId, execution.executionId);
      });
    } catch (error) {
      if (signal.aborted) return;
      const providerError = error instanceof VideoProviderError ? error : undefined;
      const status = providerError?.httpStatus;
      videoLog.error("Canvas video submission failed", {
        executionId: execution.executionId,
        endpointType: execution.metadata.model.endpointType,
        stage: receivedReceipt ? "record-receipt" : "create",
        errorCode:
          providerError?.code ?? (receivedReceipt ? "RECEIPT_SAVE_FAILED" : "UNEXPECTED_ERROR"),
        httpStatus: status,
        networkPhase: providerError?.network?.phase,
      });
      if (providerError?.code === "QUEUE_FULL") {
        await this.finishVideoFailure(
          projectId,
          execution,
          "failed",
          "CALL_FAILED",
          "视频服务当前排队已满，未创建任务，请稍后重试。",
        );
      } else if (
        providerError?.code === "HTTP_ERROR" &&
        status !== undefined &&
        status >= 400 &&
        status < 500 &&
        status !== 408
      ) {
        await this.finishVideoFailure(
          projectId,
          execution,
          "failed",
          "CALL_FAILED",
          status === 404
            ? "视频创建接口返回 HTTP 404。请核对服务商、Base URL 和接口模型 ID。"
            : `视频服务拒绝创建任务（HTTP ${status}）。`,
        );
      } else {
        await this.finishVideoFailure(
          projectId,
          execution,
          "unknown",
          "OUTCOME_UNKNOWN",
          unconfirmedVideoSubmission(providerError, receivedReceipt),
        );
      }
      return;
    }
    await this.observeVideo(projectId, root, current, task, signal);
  }

  /** 优先对账已发布字节，必要时通过同一连接和任务 ID 恢复下载或轮询。 */
  private async recoverVideo(projectId: string, execution: CanvasExecution): Promise<void> {
    if (execution.metadata.phase === "results-settled") return;
    const pending = execution.results.some((result) => result.status === "pending");
    if (execution.closedAt !== null && !pending) return;
    const records = this.workspace.records;
    const root = await this.workspace.projects.resolveProjectRoot(projectId).catch(() => null);
    if (pending && root && (await this.publisher.recover(projectId, root, execution))) return;
    const receipt =
      execution.closedAt === null && videoDeadline(execution) > Date.now()
        ? records.videoTask(execution.executionId)
        : undefined;
    const task = receipt && this.videos.restore(execution.metadata.model, receipt);
    if (task && root) {
      records.resumeVideoTask(execution.executionId);
      this.schedule(projectId, execution.executionId, (signal) =>
        this.observeVideo(projectId, root, execution, task, signal),
      );
    } else if (execution.status !== "unknown" || pending) {
      // 没有可续查的任务时保留已有诊断，仍需收口未完成的本地发布。
      await this.finishVideoFailure(
        projectId,
        execution,
        "unknown",
        "OUTCOME_UNKNOWN",
        "Backend 重启后无法继续观察原视频任务，请查看原执行或结束观察。",
      );
    }
  }

  private async observeVideo(
    projectId: string,
    root: string,
    execution: CanvasExecution,
    task: CanvasVideoTask,
    signal: AbortSignal,
  ): Promise<void> {
    const outcome = await this.videos.observe(task, videoDeadline(execution), signal, (progress) =>
      this.workspace.projects.access.use(projectId, () =>
        this.workspace.records.updateVideoProgress(execution.executionId, progress),
      ),
    );
    if (outcome.status === "completed") {
      await this.publisher.publishVideo(projectId, root, execution, outcome.data);
    } else if (outcome.status !== "interrupted") {
      await this.finishVideoFailure(
        projectId,
        execution,
        outcome.status,
        outcome.code,
        outcome.message,
      );
    }
  }

  /** 发布中断后使用原候选收口。缺少可确认结果的生成保留观察槽。 */
  private async finishVideoFailure(
    projectId: string,
    execution: CanvasExecution,
    status: "failed" | "unknown",
    code: CanvasExecutionResultCode,
    message: string,
  ): Promise<void> {
    await this.workspace.projects.access.use(projectId, () => {
      const records = this.workspace.records;
      const current = records.require(execution.workflowId, execution.executionId);
      const pending = current.results.find((result) => result.status === "pending");
      if (pending) {
        records.settleResult(pending.id, "failed", {
          code: status === "unknown" ? "RESULT_DOWNLOAD_FAILED" : code,
          message: status === "unknown" ? "未能恢复下载原视频结果。" : message,
        });
      } else if (!current.metadata.phase) {
        records.terminate(execution.executionId, status, code, message, status === "failed");
      }
    });
  }
}

/** 根据已确认的创建阶段提供可展示的原因。 */
function unconfirmedVideoSubmission(
  error: VideoProviderError | undefined,
  receivedReceipt: boolean,
): string {
  if (receivedReceipt) return "视频服务已返回任务编号，本地保存回执失败。";
  if (error?.code === "INVALID_RESPONSE" || error?.code === "RESPONSE_TOO_LARGE")
    return "无法从视频服务的创建回执中取得有效任务编号。";
  if (error?.code === "NETWORK_ERROR") {
    if (error.network?.phase === "response-body")
      return "已收到视频服务响应，但读取任务回执时连接中断或超时。";
    return "创建请求连接中断或超时，无法确认视频服务是否已接收。";
  }
  if (error?.httpStatus !== undefined)
    return `视频服务返回 HTTP ${error.httpStatus}，无法确认任务是否已创建。`;
  return "无法确认视频任务是否已创建。";
}

function videoDeadline(execution: CanvasExecution): number {
  return (execution.metadata.startedAt ?? execution.createdAt) + CANVAS_VIDEO_OBSERVATION_MS;
}

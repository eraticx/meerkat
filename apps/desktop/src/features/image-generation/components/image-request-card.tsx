import { useState, useEffect } from "react";
import { LoaderCircle, RotateCcw, Sparkles } from "lucide-react";
import {
  getImageExecutionDimensions,
  type ImageExecutionSnapshot,
  type ImageRequestState,
  type ImageItem,
  type ImageFailure,
  type ImageRequest,
  type PiAgentMessage,
} from "@meerkat/protocol";
import type { ImageCreation } from "@/features/image-generation/hooks/use-image-creation";
import { saveGeneratedImage } from "@/features/image-generation/lib/save-generated-image";
import { cn } from "@/lib/utils";
import { useSessionStore } from "@/features/session/state/session-store";
import { Button } from "@/components/ui/button";
import { userMessageText } from "./message-images";
import { IMAGE_STYLE_LABELS } from "./image-creation-presets";
import { ImageResultCard } from "./image-result-card";
import { ImageGenerationPlaceholder } from "./image-generation-placeholder";

const PHASE_LABELS: Record<ImageRequestState["phase"], string> = {
  receiving: "接收中",
  accepted: "已接受，等待执行",
  running: "正在创作",
  succeeded: "完成",
  partial: "部分完成",
  failed: "生成失败",
  unknown: "结果未知",
  not_started: "未开始",
  not_generated: "本次未生成图片",
  interrupted: "执行已中断",
  stopped: "已停止等待",
  not_accepted: "未接受",
  inconsistent: "恢复失败",
};
const ITEM_LABELS: Record<ImageItem["state"], string> = {
  pending: "等待开始",
  started: "生成中",
  succeeded: "已生成",
  failed: "失败",
  unknown: "结果未知",
  not_started: "未开始",
};
const FAILURE_STAGE_LABELS: Record<ImageFailure["stage"], string> = {
  request: "图片服务请求",
  response: "生成结果读取",
  download: "图片下载",
  validation: "图片校验",
  storage: "本地保存",
};
const FAILURE_CODE_LABELS: Record<ImageFailure["code"], string> = {
  INVALID_REQUEST: "请求参数或接口地址无效",
  HTTP_ERROR: "接口返回错误",
  OUTPUT_SIZE_REJECTED: "所选比例对应的尺寸被拒绝",
  TIMEOUT: "等待超时",
  ABORTED: "等待已中止",
  NETWORK_ERROR: "连接或数据传输失败",
  INVALID_RESPONSE: "返回格式不兼容",
  INVALID_IMAGE: "图片数据或下载地址无效",
  RESPONSE_TOO_LARGE: "返回数据超过大小限制",
  EMPTY_RESPONSE: "返回内容为空",
  REQUEST_FAILED: "执行异常",
  VALIDATION_FAILED: "图片格式、完整性或尺寸不符合要求",
  STORAGE_FAILED: "图片文件或索引保存失败",
};

/** 优先显示脱敏的原始失败原因；缺少原因的历史记录沿用中文错误提示。 */
function imageFailureText(item: ImageItem): string {
  if (item.failure) {
    const { stage, code, httpStatus, message } = item.failure;
    const reason = message ?? FAILURE_CODE_LABELS[code];
    return `（${FAILURE_STAGE_LABELS[stage]}：${reason}${httpStatus !== undefined ? `，HTTP ${httpStatus}` : ""}）`;
  }
  switch (item.reasonCode) {
    case "SAVE_FAILED":
      return "（本地存储失败）";
    case "INVALID_IMAGE":
      return "（返回的图片数据无效）";
    case "NO_IMAGE":
      return "（未返回图片）";
    case "UPSTREAM_REJECTED":
      return "（图片服务拒绝了请求）";
    case "DOWNLOAD_FAILED":
      return "（图片服务已返回结果地址，但下载失败）";
    default:
      return "";
  }
}

/** 汇总串行执行项的实际耗时；有执行项缺少记录时省略，避免误报整轮时长。 */
function executionDuration(items: readonly ImageItem[]): number | null {
  const executed = items.filter((item) => item.state !== "pending" && item.state !== "not_started");
  return executed.length && executed.every((item) => item.elapsedMs !== undefined)
    ? executed.reduce((total, item) => total + (item.elapsedMs ?? 0), 0)
    : null;
}

/** 优先按历史原生尺寸核验，缺省按请求比例允许一像素取整差异。 */
function matchesRequestedDimensions(
  image: ImageItem["images"][number],
  aspectRatio: ImageRequest["aspectRatio"],
  snapshot?: ImageExecutionSnapshot,
): boolean {
  const expected = snapshot && getImageExecutionDimensions(snapshot);
  if (expected) return image.width === expected.width && image.height === expected.height;
  if (!aspectRatio) return true;
  const parts = aspectRatio.split(":");
  const ratio = Number(parts[0]) / Number(parts[1]);
  return (
    Math.abs(image.width - image.height * ratio) <= 1 ||
    Math.abs(image.height - image.width / ratio) <= 1
  );
}

/** 真实图片调用在回复下方占位并原位展示大图，保留进度、失败诊断和重试操作。 */
export function ImageRequestCard({
  state,
  userMessage,
  editingImageIds,
  creation,
  disabled,
  setPreview,
  onSelectImage,
  onError,
}: {
  readonly state: ImageRequestState;
  readonly userMessage: Extract<PiAgentMessage, { role: "user" }> | undefined;
  readonly editingImageIds: ReadonlySet<string>;
  readonly creation: Pick<
    ImageCreation,
    "models" | "sourceId" | "modeDisabledReason" | "uncertain" | "regenerate"
  >;
  readonly disabled: boolean;
  readonly setPreview: (id: string) => void;
  /** 将图片设为编辑来源并聚焦输入区，不立即发起生成。 */
  readonly onSelectImage: (id: string) => void;
  readonly onError: (message: string) => void;
}) {
  const sessionId = useSessionStore((store) => store.selectedSessionId);
  const description =
    state.result?.prompt ?? (userMessage ? userMessageText(userMessage.content) : "图片请求");
  const timestamp = userMessage?.timestamp;
  const items = state.result?.items ?? state.items;
  const pending = ["receiving", "accepted", "running"].includes(state.phase);
  const requestedCount = state.request?.count ?? state.summary.plannedItemCount;
  const request = state.result?.request ?? state.request;
  const aspectRatio = request?.aspectRatio;
  const executionSnapshot = state.result?.executionSnapshot;
  const resolution =
    executionSnapshot?.provider === "agnes"
      ? executionSnapshot.outputOptions.size
      : request?.resolution;
  const failedItems = items.filter((item) => item.state === "failed" && !item.images.length);
  const sizeRejected = failedItems.some((item) => item.failure?.code === "OUTPUT_SIZE_REJECTED");
  const parameterRejected = failedItems.some(
    (item) =>
      item.failure?.stage === "request" &&
      item.failure.code === "HTTP_ERROR" &&
      (item.failure.httpStatus === 400 || item.failure.httpStatus === 422),
  );
  const modelName =
    creation.models.find(
      (model) =>
        model.providerId === state.request?.providerId && model.modelId === state.request?.modelId,
    )?.name ??
    state.request?.modelId ??
    "图片模型";
  const styleLabel = state.request?.stylePreset
    ? IMAGE_STYLE_LABELS[state.request.stylePreset]
    : null;
  const images = items.flatMap((item) =>
    item.images.map((image) => ({ image, itemIndex: item.itemIndex })),
  );
  const mismatchedImages = images.filter(
    ({ image }) => !matchesRequestedDimensions(image, aspectRatio, executionSnapshot),
  );
  const displayItems: readonly Pick<ImageItem, "itemIndex" | "state" | "images">[] = items.length
    ? items
    : Array.from({ length: requestedCount }, (_, itemIndex) => ({
        itemIndex,
        state: "pending" as const,
        images: [],
      }));
  const waitingItems = pending
    ? displayItems.filter(
        (item) => !item.images.length && (item.state === "pending" || item.state === "started"),
      )
    : [];
  const incompleteItems = items.filter(
    (item) => item.state !== "succeeded" && item.state !== "pending" && item.state !== "started",
  );
  const duration = executionDuration(items);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!pending) return;
    const startedAt = timestamp ?? Date.now();
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [pending, timestamp]);

  return (
    <article className="@container/image-results mb-6 min-w-0 space-y-4">
      <div className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {pending ? (
          <LoaderCircle aria-hidden="true" className="size-4 shrink-0 animate-spin text-primary" />
        ) : (
          <Sparkles aria-hidden="true" className="size-4 shrink-0 text-primary" />
        )}
        <span className="min-w-0 break-words font-medium">
          {pending
            ? `使用 ${modelName} ${state.request?.operation === "image-edit" ? "修改" : "创作"} ${requestedCount} 张图片`
            : state.summary.actualImageCount
              ? `已使用 ${modelName} 生成 ${state.summary.actualImageCount} 张图片`
              : `使用 ${modelName} 请求 ${requestedCount} 张图片`}
        </span>
        <span className="shrink-0 text-muted-foreground">
          {aspectRatio ? `请求比例 ${aspectRatio}` : "服务商默认比例"}
          {resolution ? ` · ${resolution}` : ""}
        </span>
        <span aria-hidden="true" className="text-muted-foreground/50">
          ·
        </span>
        <span
          aria-live="polite"
          className={cn(
            "font-medium",
            state.phase === "succeeded"
              ? "text-primary"
              : state.phase === "failed" ||
                  state.phase === "inconsistent" ||
                  state.phase === "not_accepted"
                ? "text-destructive"
                : "",
          )}
        >
          {state.phase === "succeeded" && duration !== null
            ? `${(duration / 1000).toFixed(1)}s `
            : ""}
          {PHASE_LABELS[state.phase]}
        </span>
      </div>
      {images.length || waitingItems.length ? (
        <div
          className={cn(
            "grid gap-4",
            images.length + waitingItems.length > 1 ? "@min-[32rem]/image-results:grid-cols-2" : "",
          )}
        >
          {displayItems.flatMap((item) => {
            if (!item.images.length)
              return pending && (item.state === "pending" || item.state === "started")
                ? [
                    <ImageGenerationPlaceholder
                      key={`item:${item.itemIndex}:0`}
                      aspectRatio={aspectRatio}
                      started={item.state === "started"}
                      index={item.itemIndex + 1}
                      count={requestedCount}
                      elapsed={elapsed}
                    />,
                  ]
                : [];
            return item.images.map((image, imageIndex) => {
              const id = image.canonical.attachmentId;
              const unavailable = state.unavailableAttachmentIds.includes(id);
              const editingImage = editingImageIds.has(id);
              const index = images.findIndex((entry) => entry.image === image) + 1;
              return (
                <ImageResultCard
                  key={`item:${item.itemIndex}:${imageIndex}`}
                  image={image}
                  index={index}
                  description={styleLabel ? `${styleLabel} · ${description}` : description}
                  selected={creation.sourceId === id}
                  editing={editingImage}
                  unavailable={unavailable}
                  selectionDisabled={
                    disabled ||
                    Boolean(creation.modeDisabledReason) ||
                    Boolean(creation.uncertain) ||
                    unavailable
                  }
                  onPreview={() => setPreview(id)}
                  onSelect={() => onSelectImage(id)}
                  onSave={() => {
                    if (!sessionId) return;
                    void saveGeneratedImage(id, image.canonical.mediaType, sessionId).catch(() =>
                      onError("图片保存失败，请检查文件是否仍可读取。"),
                    );
                  }}
                />
              );
            });
          })}
        </div>
      ) : null}
      {incompleteItems.length ? (
        <ul className="space-y-1 rounded-xl border border-border/60 bg-muted/20 p-3 text-xs leading-5 text-muted-foreground">
          {incompleteItems.map((item) => (
            <li key={item.itemIndex} className="break-words">
              第 {item.itemIndex + 1} 项：{ITEM_LABELS[item.state]}
              {imageFailureText(item)}
            </li>
          ))}
        </ul>
      ) : null}
      {aspectRatio && sizeRejected ? (
        <p className="text-xs leading-5 text-muted-foreground">
          图片服务拒绝了所选比例对应的尺寸。可关闭比例设置，使用服务商默认比例。
        </p>
      ) : aspectRatio && parameterRejected ? (
        <p className="text-xs leading-5 text-muted-foreground">
          如果服务商提示与比例或尺寸有关，可关闭比例设置后重新提交。
        </p>
      ) : null}
      {mismatchedImages.length ? (
        <p className="text-xs leading-5 text-muted-foreground">
          返回尺寸与请求规格 {[resolution, aspectRatio].filter(Boolean).join(" / ") || "服务商默认"}{" "}
          不一致：
          {mismatchedImages.map(({ image }) => `${image.width} × ${image.height}`).join("、")}。
          原图已保留。
        </p>
      ) : null}
      {state.unavailableAttachmentIds.length ? (
        <p className="text-xs text-destructive">
          部分原图文件不可用；历史生成结果保留，不会自动补图。
        </p>
      ) : null}
      {items.some((item) => item.failure?.stage === "download") ? (
        <p className="text-xs text-muted-foreground">
          图片服务已返回结果地址，但图片下载失败，未能保存完整结果。
        </p>
      ) : state.phase === "unknown" || items.some((item) => item.state === "unknown") ? (
        <p className="text-xs text-muted-foreground">供应商结果无法确认，此项不会自动重试。</p>
      ) : null}
      {state.phase === "stopped" ? (
        <p className="text-xs text-muted-foreground">
          等待已停止，已生成的图片仍可查看；供应商是否取消无法确认。
        </p>
      ) : null}
      {state.reasonCode === "TOOL_NOT_EXECUTED" ? (
        <p className="text-xs text-muted-foreground">
          生成工具未能执行，请检查权限或输入后提交新请求。
        </p>
      ) : null}
      {state.reasonCode === "NO_TOOL_CALL" ||
      state.reasonCode === "MODEL_FAILED_BEFORE_TOOL" ||
      state.reasonCode === "BACKEND_RESTARTED" ? (
        <p className="text-xs text-muted-foreground">
          {state.reasonCode === "NO_TOOL_CALL"
            ? "本轮未调用图片工具，可检查描述后提交新请求。"
            : state.reasonCode === "MODEL_FAILED_BEFORE_TOOL"
              ? "对话模型在生图前中断，图片请求未执行。"
              : "执行中断，当前请求不会自动重发。"}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1 text-muted-foreground">
        {state.result ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || Boolean(creation.modeDisabledReason)}
            onClick={() => creation.regenerate(state)}
          >
            <RotateCcw aria-hidden="true" />
            重新生成
          </Button>
        ) : null}
        {state.result && failedItems.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || Boolean(creation.modeDisabledReason)}
            onClick={() => creation.regenerate(state, true)}
          >
            仅重试失败项
          </Button>
        ) : null}
        {state.result && aspectRatio && failedItems.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || Boolean(creation.modeDisabledReason)}
            onClick={() => creation.regenerate(state, true, { useDefaultAspectRatio: true })}
          >
            关闭比例后重试失败项
          </Button>
        ) : null}
      </div>
    </article>
  );
}

import {
  attachmentPlaceholder,
  imageBatchResultSchema,
  type ImageBatchInput,
  type ImageBatchItem,
  type ImageBatchResult,
  type ImageGenerationResult,
  type ImageExecutionSnapshot,
} from "@meerkat/protocol";
import type { ToolResultMaterial, ToolResult } from "@meerkat/tool-execution";

/** Aggregates actual request items; multiple images from one request do not become extra planned items. */
export function aggregateImageBatch(
  sessionId: string,
  input: ImageBatchInput,
  items: readonly ImageBatchItem[],
  snapshot: ImageExecutionSnapshot | null,
  stopped: boolean,
): ImageBatchResult {
  const complete: ImageBatchItem[] = Array.from(
    { length: input.count },
    (_, itemIndex) =>
      items[itemIndex] ?? {
        itemIndex,
        state: "not_started",
        reasonCode: "NOT_STARTED",
        images: [],
        childInvocationId: null,
        resultEntryId: null,
      },
  );
  const hasImages = complete.some((item) => item.images.length > 0);
  const outcome = stopped
    ? "stopped"
    : complete.every((item) => item.state === "succeeded")
      ? "succeeded"
      : hasImages
        ? "partial"
        : complete.some((item) => item.state === "unknown")
          ? "unknown"
          : complete.some((item) => item.state === "failed")
            ? "failed"
            : "not_started";
  return imageBatchResultSchema.parse({
    type: "meerkat.image-result.v1",
    kind: "batch",
    originSessionId: sessionId,
    input,
    executionSnapshot: snapshot,
    items: complete,
    outcome,
    stopped,
  });
}

/** Emits canonical references only; the normal attachment boundary supplies model-visible bytes. */
export function imageToolResultMaterial(
  result: ImageGenerationResult,
): ToolResult<ImageGenerationResult> & ToolResultMaterial {
  const items = result.kind === "single" ? [result.item] : result.items;
  const images = items.flatMap((item) => item.images);
  const failures = items.flatMap((item) =>
    item.failure ? [`第 ${item.itemIndex + 1} 项：${JSON.stringify(item.failure)}`] : [],
  );
  const usage = result.kind === "single" ? result.item.usage : undefined;
  return {
    content: [
      {
        type: "text",
        text: [`图片生成 ${result.outcome}，已保存 ${images.length} 张图片。`, ...failures].join(
          "\n",
        ),
      },
      ...images.map((image) => ({
        type: "text" as const,
        text: attachmentPlaceholder(image.canonical.attachmentId),
      })),
    ],
    details: result,
    ...(usage
      ? {
          usage: {
            input: usage.input,
            output: usage.output,
            cacheRead: usage.cacheRead,
            cacheWrite: usage.cacheWrite,
            totalTokens: usage.totalTokens,
            cost: {
              input: usage.cost.input,
              output: usage.cost.output,
              cacheRead: usage.cost.cacheRead,
              cacheWrite: usage.cost.cacheWrite,
              total: usage.cost.total,
              ...(usage.cost.totalFromProvider === undefined
                ? {}
                : { totalFromProvider: usage.cost.totalFromProvider }),
            },
            ...(usage.cacheWrite1h === undefined ? {} : { cacheWrite1h: usage.cacheWrite1h }),
            ...(usage.reasoning === undefined ? {} : { reasoning: usage.reasoning }),
          },
        }
      : {}),
    isError: result.kind === "single" ? result.outcome !== "succeeded" : images.length === 0,
  };
}

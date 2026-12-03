import type { ImageResult } from "@meerkat/protocol";
import type { ToolResultMaterial } from "@meerkat/tool-execution";

/** Terminal aggregation preserves successes and separates uncertainty from safe retry candidates. */
export function finishImageResult(result: ImageResult, stopped = result.stopped): ImageResult {
  const items = result.items.map((item) =>
    item.state === "started"
      ? { ...item, state: "unknown" as const, reasonCode: "OUTCOME_UNKNOWN" as const }
      : item.state === "pending"
        ? { ...item, state: "not_started" as const, reasonCode: "NOT_STARTED" as const }
        : item,
  );
  const success = items.some((item) => item.images.length > 0);
  const complete =
    items.every((item) => item.state === "succeeded") &&
    items.reduce((count, item) => count + item.images.length, 0) === result.request.count;
  const outcome = stopped
    ? "stopped"
    : complete
      ? "succeeded"
      : success
        ? "partial"
        : items.some((item) => item.state === "unknown")
          ? "unknown"
          : items.some((item) => item.state === "failed")
            ? "failed"
            : "not_started";
  return { ...result, items, stopped, outcome };
}

/** 恢复正文保留安全失败诊断，供对话模型解释原因；原图附件仍在 details 中供导出和编辑。 */
export function imageResultMaterial(result: ImageResult): ToolResultMaterial {
  const count = result.items.reduce((total, item) => total + item.images.length, 0);
  const failures = result.items.flatMap((item) =>
    item.failure ? [`第 ${item.itemIndex + 1} 项失败诊断：${JSON.stringify(item.failure)}。`] : [],
  );
  const downloadFailed = result.items.some((item) => item.failure?.stage === "download");
  return {
    content: [
      {
        type: "text",
        text: [
          `图片请求${result.outcome}，已保存 ${count} 张图片。`,
          ...(downloadFailed ? ["图片服务已返回结果地址，但图片下载失败。"] : []),
          ...failures,
        ].join("\n"),
      },
    ],
    details: result,
    isError: count === 0,
  };
}

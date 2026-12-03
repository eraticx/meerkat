import { canvasImageUrl } from "@meerkat/local-client";
import type { CanvasExecutionResultCode } from "@meerkat/protocol";
import { Button } from "@/components/ui/button";
import type { CanvasExecutionView } from "../hooks/use-canvas-execution";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import { addCanvasReference } from "../state/draft";
import { CanvasVideoPlayer } from "./video-player";
import { canvasActionLabels, canvasExecutionDisplayStatus } from "./execution-status";

const reasonLabels: Record<CanvasExecutionResultCode, string> = {
  CALL_FAILED: "服务拒绝本次请求。",
  RESULT_DOWNLOAD_FAILED: "结果下载失败。",
  NO_RESULT: "模型未返回产物。",
  OUTCOME_UNKNOWN: "原调用结果无法确认，请先查询或结束观察。",
  RESULT_SAVE_FAILED: "部分候选保存失败。",
  INVALID_OUTPUT: "模型产物无效。",
  REFERENCE_MISMATCH: "优化结果改变了引用标签。",
  CANCELLED: "未提交请求已取消。",
  NOT_SUBMITTED: "请求尚未提交。",
};

/** 展示原执行、模型快照及可选择的本地结果。 */
export function CanvasHistoryPanel({
  projectId,
  nodeId,
  document,
  execution,
  onPreview,
}: {
  readonly projectId: string;
  readonly nodeId: string | null;
  readonly document: CanvasDocument;
  readonly execution: CanvasExecutionView;
  readonly onPreview: (src: string, alt: string) => void;
}) {
  const locked = Boolean(nodeId && document.workflow?.lockedNodeIds.includes(nodeId));
  const node = document.draft.nodes.find((item) => item.nodeId === nodeId);
  const confirmed = execution.lastExecution;
  const records =
    confirmed?.action === execution.action &&
    !execution.history.some((record) => record.executionId === confirmed.executionId)
      ? [confirmed, ...execution.history]
      : execution.history;
  return (
    <section className="space-y-3 border-t pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {nodeId && !execution.allNodes ? "节点历史与候选" : "项目历史与候选"}
        </h3>
        <select
          aria-label="历史操作类型"
          value={execution.action}
          className="rounded-md border bg-background p-1 text-xs"
          onChange={(event) => execution.setAction(event.target.value as typeof execution.action)}
        >
          {Object.entries(canvasActionLabels).map(([action, label]) => (
            <option key={action} value={action}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {nodeId ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={execution.allNodes}
            onChange={(event) => execution.setAllNodes(event.target.checked)}
          />
          查看全项目
        </label>
      ) : null}
      {records.length === 0 ? (
        <p className="text-xs text-muted-foreground">此操作尚无执行历史。</p>
      ) : (
        records.map((record) => (
          <article key={record.executionId} className="space-y-2 rounded-lg border p-3">
            {record.executionId === confirmed?.executionId &&
            !execution.history.some((item) => item.executionId === record.executionId) ? (
              <p className="text-xs font-medium">已确认的原提交</p>
            ) : null}
            <div className="flex justify-between text-xs">
              <span
                className={
                  record.status === "unknown"
                    ? "text-amber-600"
                    : record.status === "failed"
                      ? "text-destructive"
                      : "text-foreground"
                }
              >
                {canvasExecutionDisplayStatus(record)}
              </span>
              <time>{new Date(record.createdAt).toLocaleString()}</time>
            </div>
            <p className="text-xs">
              {record.metadata.model.providerName} · {record.metadata.model.modelName}
            </p>
            {record.nodeId !== nodeId ? (
              <p className="text-[10px] text-muted-foreground">
                来源：
                {document.draft.nodes.find((node) => node.nodeId === record.nodeId)?.config.title ??
                  "已删除节点"}
              </p>
            ) : null}
            <p
              className="truncate text-[10px] text-muted-foreground"
              title={record.metadata.model.endpointType}
            >
              {record.metadata.model.modelId}
            </p>
            {record.message || record.resultCode ? (
              <p className="text-xs text-muted-foreground">
                {record.message ?? (record.resultCode ? reasonLabels[record.resultCode] : null)}
              </p>
            ) : null}
            {record.status === "unknown" && record.closedAt === null ? (
              <div className="space-y-2">
                <p className="text-xs text-amber-600">
                  原调用仍可能返回。结束观察后再次生成会新建独立调用，可能重复计费。
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    execution.busy || record.results.some((result) => result.status === "pending")
                  }
                  onClick={() => void execution.close(record)}
                >
                  结束观察并解锁
                </Button>
              </div>
            ) : null}
            {record.status === "accepted" && record.closedAt === null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={execution.busy}
                onClick={() => void execution.close(record)}
              >
                取消未提交请求
              </Button>
            ) : null}
            {record.results.map((result) => (
              <div key={result.id} className="space-y-2 border-t pt-2">
                {result.status !== "available" || !result.available ? (
                  <p className="text-xs text-muted-foreground">
                    {result.status === "pending"
                      ? "候选正在保存…"
                      : result.status === "failed"
                        ? "该候选保存失败"
                        : "候选文件不可用"}
                  </p>
                ) : record.action === "optimize-prompt" ? (
                  <>
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">
                      {result.content}
                    </pre>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={locked || execution.busy || record.nodeId !== nodeId}
                      onClick={() => void execution.applyPrompt(result.id)}
                    >
                      应用到提示词
                    </Button>
                  </>
                ) : result.asset && record.action === "generate-video" ? (
                  <>
                    <CanvasVideoPlayer
                      projectId={projectId}
                      asset={result.asset}
                      className="aspect-video"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={
                        locked ||
                        execution.busy ||
                        document.conflict ||
                        node?.nodeType !== "video" ||
                        record.nodeId !== nodeId ||
                        node.selectedResultId === result.id
                      }
                      onClick={() => {
                        if (nodeId)
                          void document.selectMedia(nodeId, result).catch(document.report);
                      }}
                    >
                      {node?.selectedResultId === result.id ? "当前视频" : "设为当前视频"}
                    </Button>
                  </>
                ) : result.asset ? (
                  <>
                    <button
                      type="button"
                      className="block w-full"
                      aria-label="预览候选图片"
                      onClick={() =>
                        onPreview(
                          canvasImageUrl(projectId, result.asset?.id ?? ""),
                          result.asset?.fileName ?? "候选图片",
                        )
                      }
                    >
                      <img
                        className="max-h-56 w-full rounded object-contain"
                        src={canvasImageUrl(projectId, result.asset.id)}
                        alt={result.asset.fileName}
                        loading="lazy"
                        decoding="async"
                      />
                    </button>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={
                          locked ||
                          execution.busy ||
                          document.conflict ||
                          record.nodeId !== nodeId ||
                          document.draft.nodes.some(
                            (node) => node.nodeId === nodeId && node.selectedResultId === result.id,
                          )
                        }
                        onClick={() => {
                          if (nodeId && record.nodeId === nodeId)
                            void document.selectMedia(nodeId, result).catch(document.report);
                        }}
                      >
                        {document.draft.nodes.some(
                          (node) => node.nodeId === nodeId && node.selectedResultId === result.id,
                        )
                          ? "当前主图"
                          : "设为主图"}
                      </Button>
                      {nodeId &&
                      (node?.nodeType === "image" ||
                        (node?.nodeType === "video" && result.asset.mediaType === "image/png")) ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={locked || execution.busy}
                          onClick={() =>
                            document.change((definition) =>
                              addCanvasReference(
                                definition,
                                nodeId,
                                { kind: "result", resultId: result.id },
                                true,
                              ),
                            )
                          }
                        >
                          {node?.nodeType === "video" ? "设为首帧" : "引用此图"}
                        </Button>
                      ) : null}
                      <a
                        className="px-2 py-1 text-xs text-primary underline"
                        href={canvasImageUrl(projectId, result.asset.id, true)}
                        download={result.asset.fileName}
                      >
                        下载
                      </a>
                    </div>
                  </>
                ) : null}
              </div>
            ))}
          </article>
        ))
      )}
      {execution.nextCursor ? (
        <Button
          className="w-full"
          size="sm"
          variant="outline"
          onClick={() => void execution.loadMore()}
        >
          加载更多历史
        </Button>
      ) : null}
    </section>
  );
}

import { canvasImageUrl } from "@meerkat/local-client";
import type { CanvasImageGeneration, CanvasImageNode, CanvasReference } from "@meerkat/protocol";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import type { CanvasExecutionView } from "../hooks/use-canvas-execution";
import { addCanvasReference, removeCanvasReferences } from "../state/draft";
import { CanvasAssetPicker } from "./asset-picker";
import { canvasStatusLabels } from "./execution-status";
import { CanvasPromptOptimization } from "./model-controls";

/** 更多设置集中管理图片来源、输入图与提示词优化。 */
export function CanvasNodeEditor({
  projectId,
  node,
  document,
  execution,
}: {
  readonly projectId: string;
  readonly node: CanvasImageNode;
  readonly document: CanvasDocument;
  readonly execution: CanvasExecutionView;
}) {
  const [assetsOpen, setAssetsOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const locked = Boolean(document.workflow?.lockedNodeIds.includes(node.nodeId));
  const disabled = locked || execution.busy;
  const generation = node.config.generation;
  const imageConfiguration = generation?.actions["generate-image"];
  const inputLimits = imageConfiguration
    ? document.models.imageModels.find(
        (model) =>
          model.providerId === imageConfiguration.model.providerId &&
          model.modelConfigId === imageConfiguration.model.modelConfigId &&
          model.operations.some((operation) => operation !== "text-to-image"),
      )?.limits
    : undefined;
  const latestOptimization = document.workflow?.latestExecutions.find(
    (item) => item.nodeId === node.nodeId && item.action === "optimize-prompt",
  );
  const references = document.draft.references
    .filter((reference) => reference.targetNodeId === node.nodeId)
    .sort((a, b) => a.order - b.order);
  const change = (next: CanvasImageNode) =>
    document.change((definition) => ({
      ...definition,
      nodes: definition.nodes.map((item) => (item.nodeId === next.nodeId ? next : item)),
    }));
  const changeGeneration = (next: CanvasImageGeneration) =>
    change({ ...node, config: { ...node.config, generation: next } });
  const mention = (source: CanvasReference["source"]) =>
    document.change((definition) => addCanvasReference(definition, node.nodeId, source, true));
  return (
    <section className="space-y-3">
      <label className="block space-y-1 text-xs">
        <span>标题</span>
        <input
          className="w-full rounded-md border bg-background p-2 text-sm"
          value={node.config.title}
          maxLength={200}
          disabled={disabled}
          onChange={(event) => {
            const next = structuredClone(node);
            next.config.title = event.target.value || "图片";
            change(next);
          }}
        />
      </label>
      {locked ? (
        <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">
          此节点正在使用中，业务内容暂时只读，仍可移动节点。
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => fileInput.current?.click()}
        >
          导入图片
        </Button>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/webp,image/gif"
          disabled={disabled}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void execution.importImage(file);
          }}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-expanded={assetsOpen}
          onClick={() => setAssetsOpen((open) => !open)}
        >
          项目图片
        </Button>
      </div>
      {assetsOpen ? (
        <CanvasAssetPicker
          projectId={projectId}
          disabled={disabled}
          onError={document.report}
          onCurrent={(assetId) => {
            const next = structuredClone(node);
            next.config.content = { assetId };
            next.selectedResultId = null;
            change(next);
          }}
          onReference={(assetId) => mention({ kind: "asset", assetId })}
        />
      ) : null}
      {references.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-xs font-medium">输入图 · {references.length} 张</h3>
          {references.map((reference) => {
            const source = reference.source;
            const sourceNode =
              source.kind === "node-output"
                ? document.draft.nodes.find((item) => item.nodeId === source.nodeId)
                : null;
            const image =
              document.workflow?.referenceImages[reference.id] ??
              (sourceNode ? document.workflow?.currentImages[sourceNode.nodeId] : undefined);
            const referenceLocked =
              document.workflow?.lockedReferenceIds.includes(reference.id) ?? false;
            return (
              <div
                key={reference.id}
                className="flex items-center gap-2 rounded-md border px-2 py-1.5"
              >
                {image ? (
                  <img
                    src={canvasImageUrl(projectId, image.id)}
                    alt="引用图片"
                    loading="lazy"
                    className="size-8 shrink-0 rounded object-cover"
                  />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded bg-muted text-xs">
                    空图
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-xs">
                  {sourceNode?.config.title ??
                    (source.kind === "result" ? "固定历史图片" : "项目图片")}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label="插入 @ 引用标签"
                  title="插入 @ 引用标签"
                  disabled={disabled}
                  onClick={() => mention(source)}
                >
                  @
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled || referenceLocked}
                  onClick={() =>
                    document.change((definition) =>
                      removeCanvasReferences(definition, new Set([reference.id])),
                    )
                  }
                >
                  移除
                </Button>
              </div>
            );
          })}
          {inputLimits && references.length > inputLimits.maxInputImages ? (
            <p className="text-xs text-amber-600">
              当前模型最多支持 {inputLimits.maxInputImages} 张输入图，当前已选 {references.length}{" "}
              张，请移除多余输入图或更换模型。
            </p>
          ) : null}
          {inputLimits ? (
            <p className="text-xs text-muted-foreground">
              当前模型最多支持 {inputLimits.maxInputImages} 张输入图；单张
              {inputLimits.inputBytesExclusive ? "小于" : "不超过"}{" "}
              {inputLimits.maxInputBytes / (1024 * 1024)} MiB，格式为
              {inputLimits.squareInputOnly
                ? "正方形 PNG"
                : inputLimits.mediaTypes.map((type) => type.slice(6).toUpperCase()).join(" / ")}
              。
            </p>
          ) : null}
        </section>
      ) : null}
      {generation ? (
        <CanvasPromptOptimization
          generation={generation}
          models={document.models.promptModels}
          disabled={disabled}
          canExecute={
            !execution.pending &&
            !execution.storageBlocked &&
            !document.conflict &&
            document.workflow?.summary?.closedAt !== null
          }
          status={latestOptimization ? canvasStatusLabels[latestOptimization.status] : null}
          onChange={changeGeneration}
          onOptimize={() => void execution.start("optimize-prompt")}
        />
      ) : null}
    </section>
  );
}

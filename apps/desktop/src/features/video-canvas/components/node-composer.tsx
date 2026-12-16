import {
  resolveCanvasImageOperation,
  type CanvasImageGeneration,
  type CanvasImageNode,
} from "@meerkat/protocol";
import { ArrowUp, History, LoaderCircle, SlidersHorizontal } from "lucide-react";
import { useId } from "react";

import { Button } from "@/components/ui/button";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import type { CanvasExecutionView } from "../hooks/use-canvas-execution";
import { applyCanvasPromptWithReference, removeCanvasReferences } from "../state/draft";
import { canvasImageGenerationIssue } from "../state/generation";
import { canvasStatusLabels } from "./execution-status";
import { CanvasImageParameters } from "./image-parameters";
import { CanvasPromptEditor } from "./prompt-editor";

/** 渲染节点的创作草稿，提供提示词编辑、参数配置与纯图标提交按钮。 */
export function CanvasNodeComposer({
  projectId,
  node,
  document,
  execution,
  settingsOpen,
  historyOpen,
  onSettings,
  onHistory,
}: {
  readonly projectId: string;
  readonly node: CanvasImageNode;
  readonly document: CanvasDocument;
  readonly execution: CanvasExecutionView;
  readonly settingsOpen: boolean;
  readonly historyOpen: boolean;
  readonly onSettings: () => void;
  readonly onHistory: () => void;
}) {
  const hintId = useId();
  const generation = node.config.generation;
  const configuration = generation?.actions["generate-image"];
  const model = document.models.imageModels.find(
    (item) =>
      item.providerId === configuration?.model.providerId &&
      item.modelConfigId === configuration.model.modelConfigId,
  );
  const inputImageCount = document.draft.references.filter(
    (reference) => reference.targetNodeId === node.nodeId,
  ).length;
  const operationIssue = model ? resolveCanvasImageOperation(inputImageCount, model).issue : null;
  const locked = Boolean(document.workflow?.lockedNodeIds.includes(node.nodeId));
  const disabled = locked || execution.busy;
  const issue = locked
    ? "此节点正被执行使用，内容暂时只读；仍可移动画布布局。"
    : execution.busy
      ? "正在处理当前操作…"
      : execution.pending
        ? "提交身份待确认，请先查询原执行，不能新建生成请求。"
        : execution.storageBlocked
          ? "本地提交身份不可读，请先修复存储。"
          : document.conflict
            ? "草稿存在版本冲突，请先处理冲突后生成。"
            : document.workflow?.summary?.closedAt === null
              ? "项目中已有操作占用执行槽，请等待结束或处理原执行。"
              : canvasImageGenerationIssue(generation, model, operationIssue);
  const latest = document.workflow?.latestExecutions.find(
    (item) => item.nodeId === node.nodeId && item.action === "generate-image",
  );
  const changeGeneration = (next: CanvasImageGeneration) =>
    document.change((definition) => ({
      ...definition,
      nodes: definition.nodes.map((item) =>
        item.nodeId === node.nodeId
          ? { ...node, config: { ...node.config, generation: next } }
          : item,
      ),
    }));

  return (
    <section
      aria-label={`编辑图片节点 ${node.config.title}`}
      className="nodrag nopan nowheel max-h-[min(26rem,60vh)] w-full space-y-3 overflow-y-auto overscroll-contain rounded-2xl border border-border/80 bg-card p-3 text-foreground shadow-lg"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      {generation ? (
        <CanvasPromptEditor
          projectId={projectId}
          prompt={generation.prompt}
          definition={document.draft}
          nodeId={node.nodeId}
          disabled={disabled}
          maxInputImages={model?.limits.maxInputImages ?? null}
          currentImages={document.workflow?.currentImages ?? {}}
          referenceImages={document.workflow?.referenceImages ?? {}}
          lockedReferenceIds={document.workflow?.lockedReferenceIds ?? []}
          onChange={(prompt) => changeGeneration({ ...generation, prompt })}
          onInsertReference={(source, referenceId, prompt) =>
            document.change((definition) =>
              applyCanvasPromptWithReference(definition, node.nodeId, source, referenceId, prompt),
            )
          }
          onRemoveReference={(referenceId) =>
            document.change((definition) =>
              removeCanvasReferences(definition, new Set([referenceId])),
            )
          }
        />
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        {generation ? (
          <CanvasImageParameters
            generation={generation}
            models={document.models.imageModels}
            selected={model}
            disabled={disabled}
            onChange={changeGeneration}
          />
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            aria-label="更多设置"
            title="更多设置"
            aria-expanded={settingsOpen}
            onClick={onSettings}
          >
            <SlidersHorizontal />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label="节点历史与候选"
            title="节点历史与候选"
            aria-expanded={historyOpen}
            onClick={onHistory}
          >
            <History />
          </Button>
          <Button
            size="icon"
            className="rounded-xl"
            aria-label="发送"
            aria-describedby={hintId}
            title={issue ?? "发送"}
            disabled={disabled || Boolean(issue) || !document.workflow}
            onClick={() => void execution.start("generate-image")}
          >
            {execution.busy ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}
          </Button>
        </div>
      </div>
      <div
        id={hintId}
        role="status"
        className="space-y-1 text-[11px] leading-4 text-muted-foreground"
      >
        {issue ? <p>{issue}</p> : null}
        {latest ? <p>图片请求 · {canvasStatusLabels[latest.status]}</p> : null}
      </div>
    </section>
  );
}

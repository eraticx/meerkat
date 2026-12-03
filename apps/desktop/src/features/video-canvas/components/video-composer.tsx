import type { CanvasVideoGeneration, CanvasVideoNode } from "@meerkat/protocol";
import { ArrowUp, History, LoaderCircle } from "lucide-react";
import { useId } from "react";

import { Button } from "@/components/ui/button";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import type { CanvasExecutionView } from "../hooks/use-canvas-execution";
import { newVideoGeneration } from "../state/draft";

/** 编辑视频草稿并显式提交。保留首帧引用时由图片决定画幅。 */
export function CanvasVideoComposer({
  node,
  document,
  execution,
  settingsOpen,
  historyOpen,
  onSettings,
  onHistory,
}: {
  readonly node: CanvasVideoNode;
  readonly document: CanvasDocument;
  readonly execution: CanvasExecutionView;
  readonly settingsOpen: boolean;
  readonly historyOpen: boolean;
  readonly onSettings: () => void;
  readonly onHistory: () => void;
}) {
  const hintId = useId();
  const generation = node.config.generation ?? newVideoGeneration();
  const { model, parameters } = generation.actions["generate-video"];
  const models = document.models.videoModels;
  const selected = models.find(
    (item) => item.providerId === model.providerId && item.modelConfigId === model.modelConfigId,
  );
  const specification = selected?.specification;
  const hasFirstFrame = document.draft.references.some((ref) => ref.targetNodeId === node.nodeId);
  const operation = hasFirstFrame ? "first-frame-to-video" : "text-to-video";
  const locked = Boolean(document.workflow?.lockedNodeIds.includes(node.nodeId));
  const disabled = locked || execution.busy;
  const change = (next: CanvasVideoGeneration) =>
    document.change((definition) => ({
      ...definition,
      nodes: definition.nodes.map((item) =>
        item.nodeId === node.nodeId
          ? { ...node, config: { ...node.config, generation: next } }
          : item,
      ),
    }));
  const changeParameters = (next: typeof parameters) =>
    change({
      ...generation,
      actions: { "generate-video": { model, parameters: next } },
    });
  const duration = parameters.durationSeconds ?? specification?.durationSeconds.default;
  const ratio = parameters.aspectRatio ?? specification?.defaultAspectRatio;
  const resolution = parameters.resolution ?? specification?.resolution;
  const resolutions = specification
    ? (specification.resolutions ?? [specification.resolution])
    : [];
  const validResolution = resolution !== undefined && resolutions.includes(resolution);
  const prompt = generation.prompt.trim();
  const maxPromptCharacters = specification?.maxPromptCharacters;
  const durations = specification
    ? Array.from(
        { length: specification.durationSeconds.max - specification.durationSeconds.min + 1 },
        (_, index) => specification.durationSeconds.min + index,
      )
    : [];
  const issue = [
    locked && "此节点的内容正被执行使用。",
    document.conflict && "请先解决草稿版本冲突。",
    execution.pending && "请先确认原执行。",
    execution.storageBlocked && "请先修复本地提交身份存储。",
    document.workflow?.summary?.closedAt === null && "项目执行槽已被占用。",
    !selected && (models.length ? "请选择视频模型。" : "请在设置中启用视频模型。"),
    specification &&
      !specification.operations.includes(operation) &&
      "所选模型不支持当前视频生成模式。",
    specification && (!duration || !durations.includes(duration)) && "请重新选择输出时长。",
    specification && !validResolution && "请重新选择输出分辨率。",
    specification &&
      !hasFirstFrame &&
      (!ratio || !specification.aspectRatios.includes(ratio)) &&
      "请重新选择输出画幅。",
    !prompt && "请输入提示词。",
    maxPromptCharacters !== undefined &&
      [...prompt].length > maxPromptCharacters &&
      `提示词最多 ${maxPromptCharacters} 个字符。`,
  ].find(Boolean);
  return (
    <section
      aria-label={`编辑视频节点 ${node.config.title}`}
      className="nodrag nopan nowheel max-h-[min(26rem,60vh)] w-full space-y-3 overflow-y-auto overscroll-contain rounded-2xl border bg-card p-3 shadow-xl"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <textarea
        aria-label="视频提示词"
        className="min-h-20 w-full rounded-md border bg-background p-2 text-sm"
        placeholder="描述画面和镜头动作"
        value={generation.prompt}
        maxLength={32_000}
        disabled={disabled}
        onChange={(event) => change({ ...generation, prompt: event.target.value })}
      />
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs">
          <span>模型</span>
          <select
            className="h-8 max-w-52 truncate rounded-md border bg-background px-2"
            disabled={disabled}
            value={selected ? models.indexOf(selected) : ""}
            onChange={(event) => {
              const item = event.target.value ? models[Number(event.target.value)] : undefined;
              change({
                ...generation,
                actions: {
                  "generate-video": {
                    model: {
                      providerId: item?.providerId ?? null,
                      modelConfigId: item?.modelConfigId ?? null,
                    },
                    parameters: {},
                  },
                },
              });
            }}
          >
            <option value="">选择模型</option>
            {models.map((item, index) => (
              <option key={`${item.providerId}:${item.modelConfigId}`} value={index}>
                {item.providerName} / {item.modelName}
              </option>
            ))}
          </select>
        </label>
        {specification ? (
          <>
            <label className="grid gap-1 text-xs">
              <span>时长</span>
              <select
                className="h-8 rounded-md border bg-background px-2"
                disabled={disabled}
                value={duration && durations.includes(duration) ? duration : ""}
                onChange={(event) =>
                  changeParameters({ ...parameters, durationSeconds: Number(event.target.value) })
                }
              >
                <option value="" disabled>
                  请选择
                </option>
                {durations.map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds} 秒
                  </option>
                ))}
              </select>
            </label>
            {hasFirstFrame ? (
              <p className="pb-2 text-xs text-muted-foreground">画幅跟随首帧</p>
            ) : (
              <label className="grid gap-1 text-xs">
                <span>画幅</span>
                <select
                  className="h-8 rounded-md border bg-background px-2"
                  disabled={disabled}
                  value={ratio && specification.aspectRatios.includes(ratio) ? ratio : ""}
                  onChange={(event) => {
                    const aspectRatio = specification.aspectRatios.find(
                      (item) => item === event.target.value,
                    );
                    if (aspectRatio) changeParameters({ ...parameters, aspectRatio });
                  }}
                >
                  <option value="" disabled>
                    请选择
                  </option>
                  {specification.aspectRatios.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {resolutions.length > 1 || !validResolution ? (
              <label className="grid gap-1 text-xs">
                <span>分辨率</span>
                <select
                  className="h-8 rounded-md border bg-background px-2"
                  disabled={disabled}
                  value={validResolution ? resolution : ""}
                  onChange={(event) => {
                    const next = resolutions.find((item) => item === event.target.value);
                    if (next) changeParameters({ ...parameters, resolution: next });
                  }}
                >
                  <option value="" disabled>
                    请选择
                  </option>
                  {resolutions.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <span className="pb-2 text-xs text-muted-foreground">{resolution}</span>
            )}
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" aria-expanded={settingsOpen} onClick={onSettings}>
          {hasFirstFrame ? "管理首帧" : "设置首帧"}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="视频生成历史"
          title="视频生成历史"
          aria-expanded={historyOpen}
          onClick={onHistory}
        >
          <History />
        </Button>
        <Button
          size="icon"
          className="ml-auto rounded-xl"
          aria-label="发送"
          aria-describedby={issue ? hintId : undefined}
          title={issue || "发送"}
          disabled={disabled || Boolean(issue) || !document.workflow}
          onClick={() => void execution.start("generate-video")}
        >
          {execution.busy ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}
        </Button>
      </div>
      {issue ? (
        <p id={hintId} role="status" className="text-xs text-muted-foreground">
          {issue}
        </p>
      ) : null}
    </section>
  );
}

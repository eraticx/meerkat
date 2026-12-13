import {
  resolveCanvasVideoParameters,
  type CanvasVideoGeneration,
  type CanvasVideoNode,
} from "@meerkat/protocol";
import { ArrowUp, History, LoaderCircle } from "lucide-react";
import { useId } from "react";

import { Button } from "@/components/ui/button";
import { formatModelEndpointLabel } from "@/lib/model-endpoints";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import type { CanvasExecutionView } from "../hooks/use-canvas-execution";
import { newVideoGeneration, videoNodeFirstFrame } from "../state/draft";

/** 按模型的提交格式编辑参数，保留草稿并阻止提交失效选项。 */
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
  const { reference, image } = videoNodeFirstFrame(document.draft, document.workflow, node.nodeId);
  const hasFirstFrame = Boolean(reference);
  const frameSize = image?.width && image.height ? `${image.width}x${image.height}` : undefined;
  const output =
    specification && resolveCanvasVideoParameters(parameters, specification, hasFirstFrame);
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
  const prompt = generation.prompt.trim();
  const maxPromptCharacters = specification?.maxPromptCharacters;
  const issue = [
    locked && "此节点的内容正被执行使用。",
    document.conflict && "请先解决草稿版本冲突。",
    execution.pending && "请先确认原执行。",
    execution.storageBlocked && "请先修复本地提交身份存储。",
    document.workflow?.summary?.closedAt === null && "项目执行槽已被占用。",
    !selected && (models.length ? "请选择视频模型。" : "请在设置中启用视频模型。"),
    output?.issue,
    image && image.mediaType !== "image/png" && "当前首帧须换成 PNG 图片。",
    !prompt && "请输入提示词。",
    maxPromptCharacters !== undefined &&
      [...prompt].length > maxPromptCharacters &&
      `提示词最多 ${maxPromptCharacters} 个字符。`,
  ].find(Boolean);
  const hint =
    issue ||
    (output?.size && frameSize && frameSize !== output.size
      ? `首帧会自动适配为 ${output.size.replace("x", "×")}，画幅不同会居中裁切。`
      : undefined);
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
                {models.some(
                  (other) =>
                    other.providerId === item.providerId &&
                    other.modelName === item.modelName &&
                    other.endpointType !== item.endpointType,
                )
                  ? ` · ${formatModelEndpointLabel(item.endpointType)}`
                  : ""}
              </option>
            ))}
          </select>
        </label>
        {specification && output ? (
          <>
            <VideoChoice
              label="时长"
              options={output.durations}
              value={output.durationSeconds}
              disabled={disabled}
              suffix=" 秒"
              onChange={(durationSeconds) => changeParameters({ ...parameters, durationSeconds })}
            />
            {specification.format === "seconds-size" ? (
              <VideoChoice
                label="尺寸"
                options={specification.sizes}
                value={
                  parameters.size && (parameters.resolution || parameters.aspectRatio)
                    ? undefined
                    : output.size
                }
                disabled={disabled}
                onChange={(size) =>
                  changeParameters({ durationSeconds: parameters.durationSeconds, size })
                }
              />
            ) : (
              <>
                {hasFirstFrame && specification.format === "minimax-h3" ? (
                  <p className="pb-2 text-xs text-muted-foreground">画幅跟随首帧</p>
                ) : (
                  <VideoChoice
                    label="画幅"
                    options={specification.aspectRatios}
                    value={output.aspectRatio}
                    disabled={disabled}
                    onChange={(aspectRatio) => changeParameters({ ...parameters, aspectRatio })}
                  />
                )}
                <VideoChoice
                  label="分辨率"
                  options={output.resolutions ?? [specification.resolution]}
                  value={parameters.size ? undefined : output.resolution}
                  disabled={disabled}
                  onChange={(resolution) =>
                    changeParameters({
                      durationSeconds: parameters.durationSeconds,
                      aspectRatio: parameters.aspectRatio,
                      resolution,
                    })
                  }
                />
              </>
            )}
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {hasFirstFrame ||
        !specification ||
        specification.operations.includes("first-frame-to-video") ? (
          <Button size="sm" variant="outline" aria-expanded={settingsOpen} onClick={onSettings}>
            {hasFirstFrame ? "管理首帧" : "设置首帧"}
          </Button>
        ) : null}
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
          aria-describedby={hint ? hintId : undefined}
          title={issue || "发送"}
          disabled={disabled || Boolean(issue) || !document.workflow}
          onClick={() => void execution.start("generate-video")}
        >
          {execution.busy ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}
        </Button>
      </div>
      {hint ? (
        <p id={hintId} role="status" className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </section>
  );
}

/** 已失效的草稿值显示空选项，等待用户重新选择。 */
function VideoChoice<T extends string | number>({
  label,
  options,
  value,
  disabled,
  suffix = "",
  onChange,
}: {
  readonly label: string;
  readonly options: readonly T[];
  readonly value: T | undefined;
  readonly disabled: boolean;
  readonly suffix?: string;
  readonly onChange: (value: T) => void;
}) {
  return (
    <label className="grid gap-1 text-xs">
      <span>{label}</span>
      <select
        className="h-8 rounded-md border bg-background px-2"
        disabled={disabled}
        value={value !== undefined && options.includes(value) ? value : ""}
        onChange={(event) => {
          const next = options.find((item) => String(item) === event.target.value);
          if (next !== undefined) onChange(next);
        }}
      >
        <option value="" disabled>
          请选择
        </option>
        {options.map((item) => (
          <option key={item} value={item}>
            {item}
            {suffix}
          </option>
        ))}
      </select>
    </label>
  );
}

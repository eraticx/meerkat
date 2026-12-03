import type { CanvasImageGeneration, CanvasPromptModel } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";

/** 选择独立的文本模型并显式提交提示词优化，模型选择写回当前生成草稿。 */
export function CanvasPromptOptimization({
  generation,
  models,
  disabled,
  canExecute,
  status,
  onChange,
  onOptimize,
}: {
  readonly generation: CanvasImageGeneration;
  readonly models: readonly CanvasPromptModel[];
  readonly disabled: boolean;
  readonly canExecute: boolean;
  readonly status: string | null;
  readonly onChange: (generation: CanvasImageGeneration) => void;
  readonly onOptimize: () => void;
}) {
  const selection = generation.actions["optimize-prompt"].model;
  const selected = models.find(
    (model) =>
      model.providerId === selection.providerId && model.modelConfigId === selection.modelConfigId,
  );
  const value =
    selection.providerId || selection.modelConfigId
      ? `${selection.providerId ?? ""}:${selection.modelConfigId ?? ""}`
      : "";
  const unavailable = Boolean(value && !selected);

  return (
    <section aria-label="提示词优化" className="space-y-1.5 border-t pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="h-7 min-w-0 flex-1 basis-36 truncate rounded-md border bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 aria-invalid:border-destructive/50"
          aria-label="文本优化模型"
          aria-invalid={unavailable || undefined}
          disabled={disabled}
          value={value}
          onChange={(event) => {
            const model = models.find(
              (item) => `${item.providerId}:${item.modelConfigId}` === event.target.value,
            );
            const next = structuredClone(generation);
            next.actions["optimize-prompt"].model = model
              ? { providerId: model.providerId, modelConfigId: model.modelConfigId }
              : { providerId: null, modelConfigId: null };
            onChange(next);
          }}
        >
          <option value="">选择文本优化模型…</option>
          {unavailable ? <option value={value}>原配置已不可用，请重新选择</option> : null}
          {models.map((model) => (
            <option
              key={`${model.providerId}:${model.modelConfigId}`}
              value={`${model.providerId}:${model.modelConfigId}`}
            >
              {model.providerName} · {model.modelName}
            </option>
          ))}
        </select>
        <Button size="sm" disabled={disabled || !canExecute || !selected} onClick={onOptimize}>
          优化提示词
        </Button>
      </div>
      {status ? (
        <p role="status" className="text-xs text-muted-foreground">
          提示词优化 · {status}
        </p>
      ) : null}
    </section>
  );
}

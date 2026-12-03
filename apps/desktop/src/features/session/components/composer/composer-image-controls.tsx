import { useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { SlidersHorizontal, X } from "lucide-react";
import type { ImageRequest } from "@meerkat/protocol";

import type { ImageCreation } from "@/features/image-generation/hooks/use-image-creation";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { t } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { ImageCreationSidebar } from "@/features/image-generation/components/image-creation-sidebar";
import { ImageResolutionControl } from "@/features/image-generation/components/image-resolution-control";
import { StoredImage } from "@/features/image-generation/components/message-images";

/** 统一输入框的图片参数与模型；禁用时锁定设置，更多设置共用同一草稿。 */
export function ComposerImageSettings({
  creation,
  workspace,
}: {
  readonly creation: ImageCreation;
  readonly workspace: SessionWorkspace;
}) {
  const [open, setOpen] = useState(false);
  const disabled =
    creation.isSubmitting ||
    Boolean(creation.uncertain) ||
    workspace.isMutating ||
    Boolean(workspace.view?.isActive);
  return (
    <>
      {creation.sourceId ? (
        <div className="mb-3 flex items-center gap-3 rounded-xl border p-2 text-xs">
          <StoredImage id={creation.sourceId} compact alt={t("修改选中图片")} />
          <span className="flex-1">{t("修改选中图片")}</span>
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={disabled}
            title={t("取消来源图片")}
            aria-label={t("取消来源图片")}
            onClick={() => creation.setSource(null)}
          >
            <X />
          </Button>
        </div>
      ) : null}
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-border/60 px-3 py-2 text-xs text-muted-foreground">
        <label className="flex items-center gap-2">
          {t("宽高比")}
          <select
            aria-label={t("宽高比")}
            value={creation.aspectRatio ?? ""}
            disabled={disabled}
            onChange={(event) =>
              creation.setAspectRatio(
                event.target.value
                  ? (event.target.value as ImageRequest["aspectRatio"])
                  : undefined,
              )
            }
            className="rounded-md border bg-background px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <option value="">{t("默认")}</option>
            {(creation.selectedModel?.aspectRatios ?? []).map((ratio) => (
              <option key={ratio} value={ratio}>
                {ratio}
              </option>
            ))}
          </select>
        </label>
        <ImageResolutionControl creation={creation} disabled={disabled} />
        <label className="flex items-center gap-2">
          {t("数量")}
          <select
            aria-label={t("生成数量")}
            value={creation.count}
            disabled={disabled}
            onChange={(event) => creation.setCount(Number(event.target.value))}
            className="rounded-md border bg-background px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            {Array.from({ length: creation.selectedModel?.maxCount ?? 4 }, (_, index) => (
              <option key={index} value={index + 1}>
                {index + 1}
              </option>
            ))}
          </select>
        </label>
        <ComposerImageModel creation={creation} disabled={disabled} />
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          className="ml-auto"
          onClick={() => setOpen(true)}
        >
          <SlidersHorizontal aria-hidden="true" className="size-3.5" />
          {t("更多设置")}
        </Button>
      </div>
      <Dialog.Root open={open && creation.imageMode} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
          <Dialog.Popup className="fixed inset-y-0 right-0 z-50 flex w-80 max-w-[calc(100vw-1rem)] flex-col border-l bg-background shadow-xl outline-none">
            <Dialog.Title className="sr-only">{t("更多设置")}</Dialog.Title>
            <ImageCreationSidebar
              creation={creation}
              disabled={disabled}
              onAddInspiration={(text) => {
                if (!disabled)
                  workspace.setDraft(`${workspace.draft}${workspace.draft ? "\n" : ""}${text}`);
              }}
              onClose={() => setOpen(false)}
            />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

/** 图片参数栏的模型选择；禁用时锁定草稿，选择仅更新图片模型。 */
export function ComposerImageModel({
  creation,
  disabled,
}: {
  readonly creation: ImageCreation;
  readonly disabled: boolean;
}) {
  return (
    <label className="flex min-w-0 max-w-full items-center gap-2">
      <span className="shrink-0">{t("图片模型")}</span>
      <select
        aria-label={t("图片模型")}
        title={
          creation.selectedModel
            ? `${creation.selectedModel.providerName} / ${creation.selectedModel.name}`
            : t("选择图片模型")
        }
        value={creation.selection}
        disabled={disabled}
        onChange={(event) => creation.setSelection(event.target.value)}
        className="min-w-0 max-w-48 truncate rounded-md border bg-background px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
      >
        <option value="">{t("选择图片模型")}</option>
        {creation.models.map((model) => (
          <option
            key={`${model.providerId}:${model.modelId}`}
            value={`${model.providerId}:${model.modelId}`}
          >
            {model.providerName} / {model.name}
            {model.imageCapabilities.includes("image-edit")
              ? ` · ${t("图片编辑")}`
              : model.imageCapabilities.includes("image-to-image")
                ? ` · ${t("图生图")}`
                : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

/** 缺失配置及未知提交展示在输入框中；恢复动作仅查询或重提同一冻结身份。 */
export function ComposerImageNotice({
  creation,
  workspace,
}: {
  readonly creation: ImageCreation;
  readonly workspace: SessionWorkspace;
}) {
  if (creation.uncertain)
    return (
      <div className="mb-3 rounded-xl border p-3 text-xs leading-5" role="status">
        <p>{t("图片提交状态尚未确认，请先查询原请求。")}</p>
        <div className="mt-2 flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={creation.isSubmitting || workspace.isMutating}
            onClick={() => void creation.queryUncertain()}
          >
            {t("查看提交状态")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={creation.isSubmitting || workspace.isMutating}
            onClick={() => void creation.resubmitUncertain()}
          >
            {t("重提相同请求")}
          </Button>
        </div>
      </div>
    );
  if (!creation.imageMode) return null;
  return (
    <div className="mb-2 text-xs leading-5 text-muted-foreground" role="status">
      {!creation.models.length ? (
        <p>
          {t("请在设置中添加并启用图片模型。")}
          <button className="ml-2 underline" type="button" onClick={creation.loadModels}>
            {t("刷新模型")}
          </button>
        </p>
      ) : null}
      {!workspace.modelSelection || !workspace.agentId ? (
        <p>{t("请先配置并选择聊天模型和智能体。")}</p>
      ) : null}
      {creation.capabilityError ? <p>{t(creation.capabilityError)}</p> : null}
      {workspace.mode === "plan" ? <p>{t("请先退出计划模式再制作图片。")}</p> : null}
    </div>
  );
}

import { Tooltip } from "@base-ui/react/tooltip";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  AlertCircle,
  Check,
  GitCommitHorizontal,
  Info,
  LoaderCircle,
  MessageSquare,
  Rocket,
} from "lucide-react";
import { Link } from "react-router";

import type { ModelReference } from "@meerkat/protocol";

import { QuickModelSelector } from "@/features/settings/components/quick-model-selector";
import { SessionCompactionSettings } from "@/features/settings/components/session-compaction-settings";
import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { Button } from "@/components/ui/button";
import { getQuickModel, updateQuickModel } from "@/lib/api/quick-model";
import { listModelProviders } from "@/lib/api/model-providers";
import { t, useLocaleStore } from "@/lib/i18n";
import { useSettingsStore } from "@/features/settings/state/settings-store";
import { settingsErrorMessage } from "@/features/settings/lib/settings-page-helpers";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

/** 将快速模型与长会话压缩整合为模型设置；两个配置区独立加载和保存。 */
export function ModelSettingsPage() {
  useLocaleStore((state) => state.locale);
  const { providers, quick, isLoading, isSaving, isSaved, error, failedRequest } = useSettingsStore(
    useShallow((state) => state.defaultModels),
  );
  const setField = useSettingsStore((state) => state.setDefaultModelsField);
  const reset = useSettingsStore((state) => state.resetDefaultModels);
  const lifecycle = useRef<AbortController | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    reset();
    const controller = new AbortController();
    lifecycle.current = controller;
    void Promise.all([listModelProviders(controller.signal), getQuickModel(controller.signal)])
      .then(([models, settings]) => {
        if (controller.signal.aborted) return;
        setField("providers", models.providers);
        setField("quick", settings.quick);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setField("error", settingsErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setField("isLoading", false);
      });
    return () => {
      controller.abort();
      reset();
    };
  }, [loadAttempt, reset, setField]);

  const provider = providers.find(({ id }) => id === quick?.providerId);
  const model = provider?.models.find(({ id }) => id === quick?.modelId);
  const selectionUnavailable = Boolean(
    quick &&
    (!provider?.enabled || provider.type !== "chat" || !model?.enabled || model.type !== "chat"),
  );
  const usesAutomaticRules = !quick || selectionUnavailable;
  const hasAvailableModels = providers.some(
    (candidate) =>
      candidate.enabled &&
      candidate.type === "chat" &&
      candidate.models.some((item) => item.enabled && item.type === "chat"),
  );
  const loadFailed = Boolean(error && !failedRequest);
  const disabled = isLoading || isSaving || loadFailed;
  const hasStatus =
    selectionUnavailable ||
    isLoading ||
    isSaving ||
    isSaved ||
    (!loadFailed && !hasAvailableModels);

  /** Saves only the reference; keeps the saved value visible on failure and retains a retry request. */
  const save = async (selection: ModelReference | null): Promise<void> => {
    if (isLoading || useSettingsStore.getState().defaultModels.isSaving) return;
    if (selection?.providerId === quick?.providerId && selection?.modelId === quick?.modelId)
      return;
    const controller = lifecycle.current;
    const request = { quick: selection };
    setField("isSaving", true);
    setField("isSaved", false);
    setField("error", null);
    setField("failedRequest", null);
    try {
      const settings = await updateQuickModel(request);
      if (controller?.signal.aborted) return;
      setField("quick", settings.quick);
      setField("isSaved", true);
    } catch (cause) {
      if (controller?.signal.aborted) return;
      setField("failedRequest", request);
      setField("error", settingsErrorMessage(cause));
    } finally {
      if (!controller?.signal.aborted) setField("isSaving", false);
    }
  };

  return (
    <div
      className="flex h-full min-h-[600px] min-w-[800px] overflow-hidden bg-background text-foreground"
      data-macos-titlebar={usesMacOsTitleBarOverlay ? "" : undefined}
    >
      <SettingsSidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <header
          className="titlebar-header flex h-14 shrink-0 items-center px-4"
          data-tauri-drag-region
        >
          <h1 className="text-sm font-medium">{t("模型设置")}</h1>
        </header>
        <section className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          <div className="mx-auto w-full max-w-3xl space-y-6 py-4">
            <article
              className="rounded-xl border bg-card p-5 shadow-2xs sm:p-6"
              aria-labelledby="quick-model-heading"
            >
              <div className="flex items-center gap-2.5">
                <Rocket className="size-5" aria-hidden="true" />
                <h2 id="quick-model-heading" className="text-base font-medium">
                  {t("快速模型")}
                </h2>
                <Tooltip.Root>
                  <Tooltip.Trigger
                    type="button"
                    delay={150}
                    aria-label={t("查看详细信息")}
                    className="cursor-help rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Info className="size-4" aria-hidden="true" />
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Positioner
                      side="bottom"
                      align="start"
                      sideOffset={8}
                      className="pointer-events-none z-50"
                    >
                      <Tooltip.Popup className="w-96 max-w-[calc(100vw-2rem)] space-y-2 rounded-lg border bg-popover p-3 text-xs leading-5 text-popover-foreground shadow-md">
                        <p>
                          {t("用于会话标题和 Git 提交信息，建议选择响应快、成本低的对话模型。")}
                        </p>
                        {usesAutomaticRules ? (
                          <p>
                            {t(
                              "自动：标题优先用会话模型，再回退到上次使用或首个可用模型；提交信息优先用上次使用，再回退到首个可用模型。",
                            )}
                          </p>
                        ) : null}
                      </Tooltip.Popup>
                    </Tooltip.Positioner>
                  </Tooltip.Portal>
                </Tooltip.Root>
              </div>
              <div className="mt-5 min-w-0">
                <QuickModelSelector
                  providers={providers}
                  selection={quick}
                  disabled={disabled}
                  onChange={(selection) => void save(selection)}
                />
              </div>
              <div className="mt-4 border-t pt-3">
                <h3 className="text-xs font-medium text-muted-foreground">{t("当前用于")}</h3>
                <dl className="mt-3 space-y-3">
                  <div className="flex gap-3">
                    <MessageSquare
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <div>
                      <dt className="text-sm font-medium">{t("会话标题")}</dt>
                      <dd className="mt-1 text-xs leading-5 text-muted-foreground">
                        {t("自动命名新对话，按需修复标题。")}
                      </dd>
                    </div>
                  </div>
                  <div className="flex gap-3">
                    <GitCommitHorizontal
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <div>
                      <dt className="text-sm font-medium">{t("Git 提交信息")}</dt>
                      <dd className="mt-1 text-xs leading-5 text-muted-foreground">
                        {t("在 Git 窗口按当前变更生成提交标题和说明。")}
                      </dd>
                    </div>
                  </div>
                </dl>
              </div>
              {hasStatus ? (
                <div className="mt-5 space-y-2 border-t pt-4 text-xs leading-5 text-muted-foreground">
                  {selectionUnavailable ? (
                    <p className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 size-4 shrink-0" />
                      {t("所选模型已禁用，将按自动规则选择模型")}
                    </p>
                  ) : null}
                  {!isLoading && !loadFailed && !hasAvailableModels ? (
                    <p>
                      {t("暂无可用对话模型")}
                      <Link
                        to="/settings"
                        className="ml-2 underline underline-offset-4 hover:text-foreground"
                      >
                        {t("前往提供商管理")}
                      </Link>
                    </p>
                  ) : null}
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex min-h-5 items-center gap-1.5"
                  >
                    {isLoading || isSaving ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : isSaved ? (
                      <Check className="size-3.5" />
                    ) : null}
                    {isLoading
                      ? t("加载设置")
                      : isSaving
                        ? t("保存中")
                        : isSaved
                          ? t("已保存")
                          : null}
                  </div>
                </div>
              ) : null}
              {error ? (
                <div
                  role="alert"
                  className="mt-3 flex items-center gap-2 rounded-md bg-destructive/8 px-3 py-2 text-sm text-destructive"
                >
                  <AlertCircle className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 break-words">{error}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isLoading || isSaving}
                    onClick={() => {
                      if (failedRequest) void save(failedRequest.quick);
                      else setLoadAttempt((attempt) => attempt + 1);
                    }}
                  >
                    {t("重新尝试")}
                  </Button>
                </div>
              ) : null}
            </article>
            <SessionCompactionSettings />
          </div>
        </section>
      </main>
    </div>
  );
}

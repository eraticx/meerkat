import { useEffect, useState, type FormEvent } from "react";
import { AlertCircle, Check, LoaderCircle, Minimize2, X } from "lucide-react";
import { Link } from "react-router";

import {
  DEFAULT_SESSION_COMPACTION_TRIGGER_PERCENT,
  MAX_SESSION_COMPACTION_TRIGGER_PERCENT,
  MIN_SESSION_COMPACTION_TRIGGER_PERCENT,
} from "@meerkat/protocol";
import {
  getSessionCompactionSettings,
  MeerkatApiError,
  updateSessionCompactionSettings,
} from "@meerkat/local-client";

import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";

/** 在模型设置页独立加载和保存全局压缩比例，错误与快速模型设置互不影响。 */
export function SessionCompactionSettings() {
  useLocaleStore((state) => state.locale);
  const [value, setValue] = useState(String(DEFAULT_SESSION_COMPACTION_TRIGGER_PERCENT));
  const [savedValue, setSavedValue] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsedValue = Number(value);
  const isValid =
    Number.isInteger(parsedValue) &&
    parsedValue >= MIN_SESSION_COMPACTION_TRIGGER_PERCENT &&
    parsedValue <= MAX_SESSION_COMPACTION_TRIGGER_PERCENT;

  useEffect(() => {
    const controller = new AbortController();
    void getSessionCompactionSettings(controller.signal)
      .then((settings) => {
        if (controller.signal.aborted) return;
        const next = String(settings.triggerPercent);
        setValue(next);
        setSavedValue(next);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(settingsErrorMessage(cause, "load"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => controller.abort();
  }, [loadAttempt]);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (isLoading || isSaving || savedValue === null || !isValid || value === savedValue) return;
    setError(null);
    setIsSaved(false);
    setIsSaving(true);
    try {
      const settings = await updateSessionCompactionSettings({ triggerPercent: parsedValue });
      const next = String(settings.triggerPercent);
      setValue(next);
      setSavedValue(next);
      setIsSaved(true);
    } catch (cause) {
      setError(settingsErrorMessage(cause, "save"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <article
      className="rounded-xl border bg-card p-5 shadow-2xs sm:p-6"
      aria-labelledby="session-compaction-heading"
    >
      <form onSubmit={submit} aria-busy={isLoading || isSaving}>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2
              id="session-compaction-heading"
              className="flex items-center gap-2.5 text-base font-medium"
            >
              <Minimize2 className="size-5 shrink-0" aria-hidden="true" />
              {t("长会话压缩")}
            </h2>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">{t("长会话说明")}</p>
          </div>
          <Button
            type="submit"
            className="shrink-0"
            disabled={
              isLoading || isSaving || savedValue === null || !isValid || value === savedValue
            }
          >
            {isSaving ? <LoaderCircle className="animate-spin" /> : isSaved ? <Check /> : null}
            {isSaving ? t("保存中") : isSaved ? t("已保存") : t("保存")}
          </Button>
        </div>

        {error ? (
          <div
            role="alert"
            className="mt-4 flex items-center gap-2 rounded-md bg-destructive/8 px-3 py-2 text-sm text-destructive"
          >
            <AlertCircle className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{error}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("关闭错误提示")}
              title={t("关闭")}
              onClick={() => setError(null)}
            >
              <X />
            </Button>
          </div>
        ) : null}

        {isLoading ? (
          <div className="flex h-48 items-center justify-center text-muted-foreground">
            <LoaderCircle
              className="size-5 animate-spin"
              role="status"
              aria-label={t("加载设置")}
            />
          </div>
        ) : savedValue === null ? (
          <div className="py-6">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setIsLoading(true);
                setError(null);
                setLoadAttempt((attempt) => attempt + 1);
              }}
            >
              {t("重新尝试")}
            </Button>
          </div>
        ) : (
          <div className="grid gap-6 py-6">
            <label className="grid max-w-sm gap-2 text-sm">
              <span className="font-medium">{t("自动压缩触发比例")}</span>
              <div className="flex items-center gap-2">
                <input
                  name="triggerPercent"
                  type="number"
                  min={MIN_SESSION_COMPACTION_TRIGGER_PERCENT}
                  max={MAX_SESSION_COMPACTION_TRIGGER_PERCENT}
                  step={1}
                  value={value}
                  disabled={isSaving}
                  required
                  aria-invalid={!isValid}
                  aria-describedby="compaction-trigger-description"
                  onChange={(event) => {
                    setValue(event.target.value);
                    setIsSaved(false);
                  }}
                  className="h-9 w-28 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20"
                />
                <span className="text-muted-foreground">%</span>
              </div>
              <span
                id="compaction-trigger-description"
                className="text-xs leading-5 text-muted-foreground"
              >
                {t("自动压缩触发比例说明", {
                  min: MIN_SESSION_COMPACTION_TRIGGER_PERCENT,
                  max: MAX_SESSION_COMPACTION_TRIGGER_PERCENT,
                })}
              </span>
            </label>

            <p className="text-sm leading-6 text-muted-foreground">
              {t("自动压缩需要模型上下文长度")}{" "}
              <Link
                to="/settings"
                className="font-medium text-brand underline decoration-brand/45 underline-offset-4 transition-colors hover:decoration-brand"
              >
                {t("配置模型")}
              </Link>
            </p>
            <div className="rounded-lg border bg-surface-subtle p-4 text-sm leading-6">
              <p className="font-medium">{t("近期上下文")}</p>
              <p className="mt-1 text-muted-foreground">{t("近期上下文说明")}</p>
            </div>
          </div>
        )}
      </form>
    </article>
  );
}

function settingsErrorMessage(cause: unknown, action: "load" | "save"): string {
  return cause instanceof MeerkatApiError
    ? t(cause.message)
    : t(action === "load" ? "长会话设置读取失败" : "长会话设置保存失败");
}

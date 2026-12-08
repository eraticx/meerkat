import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  BACKEND_LOG_STATUS_EVENT,
  backendLogStatusSchema,
  type BackendLogStatus,
} from "@meerkat/protocol";
import { useEffect, useState } from "react";

import { t, useLocaleStore } from "@/lib/i18n";

/** Shows the packaged Backend's file-log health, independently of the current route and Trace. */
export function BackendLogNotice() {
  useLocaleStore((state) => state.locale);
  const [status, setStatus] = useState<BackendLogStatus | null>(null);
  const [dismissedRecoveryCount, setDismissedRecoveryCount] = useState<number | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let revision = 0;
    let unlisten: (() => void) | undefined;
    async function refresh() {
      const current = ++revision;
      const result = await invoke<unknown>("backend_log_status");
      if (disposed || current !== revision) return;
      const parsed = backendLogStatusSchema.nullable().safeParse(result);
      if (!parsed.success) return;
      setStatus(parsed.data);
      if (parsed.data?.state !== "recovered") setDismissedRecoveryCount(null);
    }
    const update = () => void refresh().catch(() => undefined);
    void listen(BACKEND_LOG_STATUS_EVENT, update).then((stop) => {
      if (disposed) stop();
      else {
        unlisten = stop;
        update();
      }
    }, update);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  if (!status) return null;
  const recovered = status.state === "recovered";
  // A brief fault can be coalesced into a recovery notice with a higher loss count.
  if (recovered && dismissedRecoveryCount === status.unwritten) return null;
  return (
    <aside className="absolute right-3 bottom-3 z-50 grid max-w-[min(40rem,calc(100%-1.5rem))] gap-1 rounded-md border border-border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
      <div className="flex items-start justify-between gap-4">
        <p role="status" className="font-medium">
          {recovered ? t("Backend 文件日志已恢复") : t("Backend 文件日志写入受限")}
        </p>
        {recovered && (
          <button
            type="button"
            className="cursor-pointer text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setDismissedRecoveryCount(status.unwritten)}
          >
            {t("关闭")}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {t("本次 Backend 未确认完整写入 {count} 条日志", { count: status.unwritten })}
        {status.reason && (
          <code className="ml-2">
            {status.code ? [status.reason, status.code].join(" / ") : status.reason}
          </code>
        )}
      </p>
      {status.unconfirmed > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("已丢弃 {dropped} 条，写入结果未确认 {unconfirmed} 条", {
            dropped: status.unwritten - status.unconfirmed,
            unconfirmed: status.unconfirmed,
          })}
        </p>
      )}
      {status.records.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer">{t("最近的降级诊断")}</summary>
          <pre className="mt-1 max-h-48 overflow-auto rounded-sm bg-muted p-2 break-all whitespace-pre-wrap select-text">
            {status.records.join("\n")}
          </pre>
        </details>
      )}
    </aside>
  );
}

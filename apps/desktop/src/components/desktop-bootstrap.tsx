import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { AlertCircle, LoaderCircle, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { initializeBackendConnection, restartBackendConnection } from "@/lib/api/client";
import { t, useLocaleStore } from "@/lib/i18n";
import { useBootstrapStore } from "@/stores/bootstrap-store";

interface DesktopBootstrapProps {
  readonly children: React.ReactNode;
}

/**
 * Holds application routes until the packaged Backend reports an authenticated connection.
 *
 * @param props - Desktop content mounted after Backend startup succeeds.
 * @returns A stable startup, failure or ready application view.
 */
export function DesktopBootstrap({ children }: DesktopBootstrapProps) {
  useLocaleStore((state) => state.locale);
  const { attempt, failureMessage, status, retry, setStatus, setFailureMessage } =
    useBootstrapStore(
      useShallow((state) => ({
        attempt: state.attempt,
        failureMessage: state.failureMessage,
        status: state.status,
        retry: state.retry,
        setStatus: state.setStatus,
        setFailureMessage: state.setFailureMessage,
      })),
    );

  useEffect(() => {
    let active = true;
    setStatus("loading");
    setFailureMessage("");
    const connect = attempt === 0 ? initializeBackendConnection : restartBackendConnection;
    void connect()
      .then(() => {
        if (active) setStatus("ready");
      })
      .catch((error: unknown) => {
        if (active) {
          setFailureMessage(describeBootstrapFailure(error));
          setStatus("failed");
        }
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  if (status === "ready") {
    return children;
  }

  return (
    <main className="flex h-full min-h-[600px] min-w-[800px] items-center justify-center bg-background px-8 text-foreground">
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        {status === "loading" ? (
          <>
            <LoaderCircle className="size-6 animate-spin text-muted-foreground" />
            <p className="text-sm text-muted-foreground">{t("正在启动 Meerkat...")}</p>
          </>
        ) : (
          <>
            <AlertCircle className="size-6 text-destructive" />
            <div className="space-y-1">
              <h1 className="text-base font-medium">{t("Backend 启动失败")}</h1>
              <p className="break-words text-sm text-muted-foreground">{failureMessage}</p>
            </div>
            <Button type="button" variant="outline" onClick={retry}>
              <RotateCcw />
              {t("重新尝试")}
            </Button>
          </>
        )}
      </div>
    </main>
  );
}

function describeBootstrapFailure(error: unknown): string {
  return typeof error === "string" && error.trim()
    ? error
    : t("请重新尝试；问题持续时请重新安装应用。");
}

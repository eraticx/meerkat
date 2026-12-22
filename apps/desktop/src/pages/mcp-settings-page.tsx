import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { useCallback, useEffect, useRef, type SetStateAction } from "react";
import { useShallow } from "zustand/react/shallow";
import { AlertCircle, LoaderCircle, X } from "lucide-react";

import type { McpServer, McpServerConfiguration } from "@meerkat/protocol";

import { McpServerForm } from "@/features/settings/components/mcp-server-form";
import { McpServerList } from "@/features/settings/components/mcp-server-list";
import { useMcpOAuth } from "@/features/settings/lib/use-mcp-oauth";
import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  createMcpServer,
  deleteMcpServer,
  getMcpServer,
  listMcpServers,
  testMcpServer,
  updateMcpServer,
} from "@/lib/api/mcp-servers";
import { MeerkatApiError } from "@meerkat/local-client";
import { t, useLocaleStore } from "@/lib/i18n";
import {
  useSettingsStore,
  type McpServerFormState,
} from "@/features/settings/state/settings-store";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

/**
 * Renders persisted MCP server configuration management.
 *
 * @returns The MCP settings workspace with CRUD dialogs and error state.
 */
export function McpSettingsPage() {
  useLocaleStore((state) => state.locale);
  const testingController = useRef<AbortController | null>(null);
  const viewController = useRef<AbortController | null>(null);
  const listRevision = useRef(0);
  const {
    servers,
    formState,
    deletingServer,
    isLoading,
    isSaving,
    loadingServerId,
    testingServerId,
    testResult,
    error,
  } = useSettingsStore(useShallow((state) => state.mcp));
  const setField = useSettingsStore((state) => state.setMcpField);
  const reset = useSettingsStore((state) => state.resetMcp);
  const setServers = (update: SetStateAction<McpServer[]>) => setField("servers", update);
  const setFormState = (update: SetStateAction<McpServerFormState>) =>
    setField("formState", update);
  const setDeletingServer = (update: SetStateAction<McpServer | null>) =>
    setField("deletingServer", update);
  const setIsSaving = (value: boolean) => setField("isSaving", value);
  const setLoadingServerId = (update: SetStateAction<string | null>) =>
    setField("loadingServerId", update);
  const setTestingServerId = (update: SetStateAction<string | null>) =>
    setField("testingServerId", update);
  const setTestResult = (
    update: SetStateAction<{ readonly serverId: string; readonly toolCount: number } | null>,
  ) => setField("testResult", update);
  const setError = (update: SetStateAction<string | null>) => setField("error", update);

  const refreshServers = useCallback(
    async (signal: AbortSignal) => {
      const revision = ++listRevision.current;
      try {
        const current = await listMcpServers(signal);
        if (!signal.aborted && revision === listRevision.current) setField("servers", current);
      } finally {
        if (!signal.aborted && revision === listRevision.current) setField("isLoading", false);
      }
    },
    [setField],
  );

  useEffect(() => {
    reset();
    const controller = new AbortController();
    viewController.current = controller;
    const load = () =>
      refreshServers(controller.signal).catch((cause: unknown) => {
        if (!controller.signal.aborted) setField("error", mcpSettingsErrorMessage(cause));
      });
    void load();
    const refresh = window.setInterval(() => void load(), 10_000);
    return () => {
      window.clearInterval(refresh);
      viewController.current = null;
      controller.abort();
      const testing = testingController.current;
      testingController.current = null;
      testing?.abort();
      reset();
    };
  }, [refreshServers, reset, setField]);

  // Both automatic and explicit tests stay scoped to the saved service and this view.
  const testServer = async (serverId: string) => {
    if (!viewController.current || testingController.current) return;
    setError(null);
    setTestResult(null);
    const controller = new AbortController();
    testingController.current = controller;
    setTestingServerId(serverId);
    try {
      const result = await testMcpServer(serverId, controller.signal);
      if (!controller.signal.aborted && "toolCount" in result) {
        setTestResult({ serverId, toolCount: result.toolCount });
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(mcpSettingsErrorMessage(cause));
    } finally {
      if (!controller.signal.aborted)
        await refreshServers(controller.signal).catch(() => undefined);
      if (testingController.current === controller) {
        testingController.current = null;
        setTestingServerId(null);
      }
    }
  };

  const oauth = useMcpOAuth({
    onAuthorized: testServer,
    refresh: refreshServers,
    onError: setError,
  });

  const editServer = async (server: McpServer) => {
    if (isSaving || loadingServerId || testingServerId) return;
    setError(null);
    setLoadingServerId(server.id);
    try {
      setFormState({ kind: "edit", server: await getMcpServer(server.id) });
    } catch (cause) {
      setError(mcpSettingsErrorMessage(cause));
    } finally {
      setLoadingServerId(null);
    }
  };

  const submitServer = async (values: McpServerConfiguration) => {
    if (isSaving || !formState) return;
    const signal = viewController.current?.signal;
    setError(null);
    setIsSaving(true);
    let saved: McpServer | undefined;
    try {
      const server =
        formState.kind === "create"
          ? await createMcpServer(values)
          : await updateMcpServer(formState.server.id, values);
      if (signal?.aborted) return;
      saved = server;
      listRevision.current += 1;
      setServers((current) =>
        current.some(({ id }) => id === server.id)
          ? current.map((candidate) => (candidate.id === server.id ? server : candidate))
          : [...current, server],
      );
      setTestResult(null);
      setFormState(null);
    } catch (cause) {
      if (!signal?.aborted) setError(mcpSettingsErrorMessage(cause));
    } finally {
      if (!signal?.aborted) setIsSaving(false);
    }
    if (saved?.enabled && saved.transport === "streamable-http") await testServer(saved.id);
  };

  const confirmDeletion = async () => {
    if (isSaving || !deletingServer) return;
    const signal = viewController.current?.signal;
    setError(null);
    setIsSaving(true);
    try {
      await deleteMcpServer(deletingServer.id);
      if (signal?.aborted) return;
      listRevision.current += 1;
      setServers((current) => current.filter(({ id }) => id !== deletingServer.id));
      if (testResult?.serverId === deletingServer.id) setTestResult(null);
      setDeletingServer(null);
    } catch (cause) {
      if (signal?.aborted) return;
      setDeletingServer(null);
      setError(mcpSettingsErrorMessage(cause));
      if (signal) await refreshServers(signal).catch(() => undefined);
    } finally {
      if (!signal?.aborted) setIsSaving(false);
    }
  };

  const editedServer = formState?.kind === "edit" ? formState.server : null;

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
          <h1 className="text-sm font-medium">{t("MCP 服务管理")}</h1>
        </header>

        {error ? (
          <div className="flex shrink-0 items-center gap-2 border-y border-destructive/20 bg-destructive/8 px-4 py-2 text-sm text-destructive">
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

        <McpServerList
          servers={servers}
          isLoading={isLoading}
          isSaving={isSaving}
          loadingServerId={loadingServerId}
          testingServerId={testingServerId}
          testResult={testResult}
          oauthProgress={oauth.progress}
          onAuthorize={(server, mode) => void oauth.start(server.id, mode)}
          onCancelAuthorization={() => void oauth.cancel()}
          onCreate={() => {
            setError(null);
            setFormState({ kind: "create" });
          }}
          onEdit={(server) => void editServer(server)}
          onTest={(server) => void testServer(server.id)}
          onDelete={setDeletingServer}
        />

        <Dialog.Root
          open={formState !== null}
          onOpenChange={(open) => !open && !isSaving && setFormState(null)}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
            <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-3rem)] w-[42rem] max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border/80 bg-popover p-5 text-popover-foreground shadow-xl outline-none">
              <Dialog.Title className="text-base font-semibold">
                {formState?.kind === "edit" ? t("编辑 MCP 服务") : t("新增 MCP 服务")}
              </Dialog.Title>
              <McpServerForm
                key={editedServer?.id ?? "create"}
                server={editedServer}
                isSaving={isSaving}
                onCancel={() => setFormState(null)}
                onSubmit={(values) => void submitServer(values)}
              />
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>

        <DeleteMcpServerDialog
          server={deletingServer}
          isSaving={isSaving}
          onClose={() => setDeletingServer(null)}
          onConfirm={() => void confirmDeletion()}
        />
      </main>
    </div>
  );
}

function DeleteMcpServerDialog({
  server,
  isSaving,
  onClose,
  onConfirm,
}: {
  readonly server: McpServer | null;
  readonly isSaving: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog.Root
      open={server !== null}
      onOpenChange={(open) => !open && !isSaving && onClose()}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-50 w-96 max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border/80 bg-popover p-5 text-popover-foreground shadow-xl outline-none">
          <AlertDialog.Title className="text-base font-semibold">
            {t("删除 MCP 服务？")}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-sm leading-5 text-muted-foreground">
            {`“${server?.name}”${t("及其启动配置将被永久删除。")}`}
            <span className="mt-2 block">
              {t("同时清除 Meerkat 管理的本机 OAuth 凭证，不会撤销服务端授权。")}
            </span>
            {server?.transport === "streamable-http" && server.oauth ? (
              <span className="mt-1 block">
                {t("之前在 Meerkat 会话通过 Pi 保存的旧授权不受影响。")}
              </span>
            ) : null}
          </AlertDialog.Description>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Close
              type="button"
              disabled={isSaving}
              className={buttonVariants({ variant: "outline" })}
            >
              {t("取消")}
            </AlertDialog.Close>
            <Button type="button" variant="destructive" disabled={isSaving} onClick={onConfirm}>
              {isSaving ? <LoaderCircle className="animate-spin" /> : null}
              {t("删除")}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function mcpSettingsErrorMessage(error: unknown): string {
  return error instanceof MeerkatApiError ? t(error.message) : t("MCP 服务操作失败，请稍后重试。");
}

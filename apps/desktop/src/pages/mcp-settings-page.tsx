import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, type SetStateAction } from "react";
import { useShallow } from "zustand/react/shallow";
import { AlertCircle, LoaderCircle, X } from "lucide-react";

import type { McpServer, McpServerConfiguration } from "@meerkat/protocol";

import { McpServerForm } from "@/features/settings/components/mcp-server-form";
import { McpServerList } from "@/features/settings/components/mcp-server-list";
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
  const setIsLoading = (value: boolean) => setField("isLoading", value);
  const setIsSaving = (value: boolean) => setField("isSaving", value);
  const setLoadingServerId = (update: SetStateAction<string | null>) =>
    setField("loadingServerId", update);
  const setTestingServerId = (update: SetStateAction<string | null>) =>
    setField("testingServerId", update);
  const setTestResult = (
    update: SetStateAction<{ readonly serverId: string; readonly toolCount: number } | null>,
  ) => setField("testResult", update);
  const setError = (update: SetStateAction<string | null>) => setField("error", update);

  useEffect(() => {
    reset();
    const controller = new AbortController();
    const load = async () => {
      try {
        setServers(await listMcpServers(controller.signal));
      } catch (cause) {
        if (!controller.signal.aborted) setError(mcpSettingsErrorMessage(cause));
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    };
    void load();
    const refresh = window.setInterval(() => void load(), 10_000);
    return () => {
      window.clearInterval(refresh);
      controller.abort();
      reset();
    };
  }, [reset]);

  useEffect(
    () => () => {
      const controller = testingController.current;
      testingController.current = null;
      controller?.abort();
    },
    [],
  );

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
    setError(null);
    setIsSaving(true);
    try {
      const server =
        formState.kind === "create"
          ? await createMcpServer(values)
          : await updateMcpServer(formState.server.id, values);
      setServers((current) =>
        formState.kind === "create"
          ? [...current, server]
          : current.map((candidate) => (candidate.id === server.id ? server : candidate)),
      );
      setTestResult(null);
      setFormState(null);
    } catch (cause) {
      setError(mcpSettingsErrorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  };

  const confirmDeletion = async () => {
    if (isSaving || !deletingServer) return;
    setError(null);
    setIsSaving(true);
    try {
      await deleteMcpServer(deletingServer.id);
      setServers((current) => current.filter(({ id }) => id !== deletingServer.id));
      if (testResult?.serverId === deletingServer.id) setTestResult(null);
      setDeletingServer(null);
    } catch (cause) {
      setDeletingServer(null);
      setError(mcpSettingsErrorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  };

  const testServer = async (server: McpServer) => {
    if (isSaving || loadingServerId || testingController.current) return;
    setError(null);
    setTestResult(null);
    const controller = new AbortController();
    testingController.current = controller;
    setTestingServerId(server.id);
    try {
      const toolCount = await testMcpServer(server.id, controller.signal);
      setTestResult({ serverId: server.id, toolCount });
      setServers(await listMcpServers(controller.signal));
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(mcpSettingsErrorMessage(cause));
        try {
          setServers(await listMcpServers(controller.signal));
        } catch {
          // Keep the connection test failure message visible even if list refresh fails.
        }
      }
    } finally {
      if (testingController.current === controller) {
        testingController.current = null;
        setTestingServerId(null);
      }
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
          onCreate={() => {
            setError(null);
            setFormState({ kind: "create" });
          }}
          onEdit={(server) => void editServer(server)}
          onTest={(server) => void testServer(server)}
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

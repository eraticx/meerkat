import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { useEffect, type FormEvent, type SetStateAction } from "react";
import { useShallow } from "zustand/react/shallow";
import { AlertCircle, LoaderCircle, Pencil, Plus, ShieldCheck, Trash2, X } from "lucide-react";

import type { CommandPermissionRule } from "@meerkat/protocol";

import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  createCommandPermissionRule,
  deleteCommandPermissionRule,
  listCommandPermissionRules,
  updateCommandPermissionRule,
} from "@/features/settings/api/command-permissions";
import { MeerkatApiError } from "@meerkat/local-client";
import { t, useLocaleStore } from "@/lib/i18n";
import { useSettingsStore } from "@/features/settings/state/settings-store";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

/**
 * Renders the manually maintained global command-prefix permissions.
 *
 * @returns The permission settings workspace with add, edit and delete actions.
 */
export function PermissionSettingsPage() {
  useLocaleStore((state) => state.locale);
  const {
    rules,
    editingRule,
    isCreatingRule,
    deletingRule,
    commandDraft,
    isLoading,
    isSaving,
    pageError,
    editError,
  } = useSettingsStore(useShallow((state) => state.permission));
  const setField = useSettingsStore((state) => state.setPermissionField);
  const reset = useSettingsStore((state) => state.resetPermission);
  const setRules = (update: SetStateAction<CommandPermissionRule[]>) => setField("rules", update);
  const setEditingRule = (update: SetStateAction<CommandPermissionRule | null>) =>
    setField("editingRule", update);
  const setIsCreatingRule = (value: boolean) => setField("isCreatingRule", value);
  const setDeletingRule = (update: SetStateAction<CommandPermissionRule | null>) =>
    setField("deletingRule", update);
  const setCommandDraft = (value: string) => setField("commandDraft", value);
  const setIsLoading = (value: boolean) => setField("isLoading", value);
  const setIsSaving = (value: boolean) => setField("isSaving", value);
  const setPageError = (update: SetStateAction<string | null>) => setField("pageError", update);
  const setEditError = (update: SetStateAction<string | null>) => setField("editError", update);

  useEffect(() => {
    reset();
    const controller = new AbortController();
    void listCommandPermissionRules(controller.signal)
      .then(setRules)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setPageError(permissionErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => {
      controller.abort();
      reset();
    };
  }, [reset]);

  const openEditor = (rule: CommandPermissionRule): void => {
    setPageError(null);
    setEditError(null);
    setCommandDraft(rule.command);
    setIsCreatingRule(false);
    setEditingRule(rule);
  };

  const openCreator = (): void => {
    setPageError(null);
    setEditError(null);
    setCommandDraft("");
    setEditingRule(null);
    setIsCreatingRule(true);
  };

  const closeEditor = (): void => {
    if (isSaving) return;
    setEditingRule(null);
    setIsCreatingRule(false);
    setEditError(null);
  };

  const submitEdit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const command = commandDraft.trim();
    if ((!editingRule && !isCreatingRule) || !command || isSaving) return;
    if (editingRule && command === editingRule.command) {
      closeEditor();
      return;
    }

    setEditError(null);
    setIsSaving(true);
    try {
      const savedRule = editingRule
        ? await updateCommandPermissionRule(editingRule.id, { command })
        : await createCommandPermissionRule({ command });
      setRules((current) =>
        editingRule
          ? current.map((rule) => (rule.id === savedRule.id ? savedRule : rule))
          : [...current, savedRule],
      );
      setEditingRule(null);
      setIsCreatingRule(false);
    } catch (cause) {
      setEditError(permissionErrorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  };

  const confirmDeletion = async (): Promise<void> => {
    if (!deletingRule || isSaving) return;
    setPageError(null);
    setIsSaving(true);
    try {
      await deleteCommandPermissionRule(deletingRule.id);
      setRules((current) => current.filter(({ id }) => id !== deletingRule.id));
      setDeletingRule(null);
    } catch (cause) {
      setDeletingRule(null);
      setPageError(permissionErrorMessage(cause));
    } finally {
      setIsSaving(false);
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
          <h1 className="text-sm font-medium">{t("权限")}</h1>
        </header>

        {pageError ? (
          <div
            role="alert"
            className="flex shrink-0 items-center gap-2 border-y border-destructive/20 bg-destructive/8 px-4 py-2 text-sm text-destructive"
          >
            <AlertCircle className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{pageError}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("关闭错误提示")}
              title={t("关闭")}
              onClick={() => setPageError(null)}
            >
              <X />
            </Button>
          </div>
        ) : null}

        <section
          aria-label={t("始终允许的命令")}
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-6"
        >
          <div className="mx-auto w-full max-w-4xl">
            <div className="flex h-14 items-center justify-between border-b">
              <h2 className="text-sm font-medium">{t("始终允许的命令")}</h2>
              <Button
                type="button"
                size="sm"
                disabled={isLoading || isSaving}
                onClick={openCreator}
              >
                <Plus data-icon="inline-start" />
                {t("添加命令权限")}
              </Button>
            </div>

            {isLoading ? (
              <div className="flex h-40 items-center justify-center text-muted-foreground">
                <LoaderCircle className="size-5 animate-spin" aria-label={t("正在加载命令权限")} />
              </div>
            ) : rules.length === 0 ? (
              <div className="flex flex-col items-center py-16 text-center text-muted-foreground">
                <ShieldCheck className="mb-3 size-6" />
                <p className="text-sm font-medium text-foreground">{t("暂无始终允许的命令")}</p>
              </div>
            ) : (
              rules.map((rule) => (
                <div
                  key={rule.id}
                  className="flex min-w-0 items-start justify-between gap-6 border-b py-4"
                >
                  <code className="min-w-0 flex-1 font-mono text-sm leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {rule.command}
                  </code>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={isSaving}
                      aria-label={`${t("编辑命令权限")} ${rule.command}`}
                      title={t("编辑命令权限")}
                      onClick={() => openEditor(rule)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="text-destructive hover:text-destructive"
                      disabled={isSaving}
                      aria-label={`${t("删除命令权限")} ${rule.command}`}
                      title={t("删除命令权限")}
                      onClick={() => setDeletingRule(rule)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <Dialog.Root
          open={editingRule !== null || isCreatingRule}
          onOpenChange={(open) => !open && closeEditor()}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
            <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-[36rem] max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border/80 bg-popover p-5 text-popover-foreground shadow-xl outline-none">
              <Dialog.Title className="text-base font-semibold">
                {isCreatingRule ? t("添加命令权限") : t("编辑命令权限")}
              </Dialog.Title>
              <form className="mt-5" onSubmit={(event) => void submitEdit(event)}>
                <label htmlFor="command-permission-prefix" className="text-sm font-medium">
                  {t("命令前缀")}
                </label>
                <textarea
                  id="command-permission-prefix"
                  autoFocus
                  rows={3}
                  required
                  maxLength={8_192}
                  disabled={isSaving}
                  value={commandDraft}
                  className="mt-2 max-h-48 min-h-20 w-full resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-sm leading-5 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:opacity-60"
                  onChange={(event) => setCommandDraft(event.target.value)}
                />
                {editError ? (
                  <p role="alert" className="mt-2 text-sm text-destructive">
                    {editError}
                  </p>
                ) : null}
                <div className="mt-5 flex justify-end gap-2">
                  <Button type="button" variant="outline" disabled={isSaving} onClick={closeEditor}>
                    {t("取消")}
                  </Button>
                  <Button type="submit" disabled={isSaving || !commandDraft.trim()}>
                    {isSaving ? <LoaderCircle className="animate-spin" /> : null}
                    {isCreatingRule ? t("添加") : t("保存")}
                  </Button>
                </div>
              </form>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>

        <AlertDialog.Root
          open={deletingRule !== null}
          onOpenChange={(open) => !open && !isSaving && setDeletingRule(null)}
        >
          <AlertDialog.Portal>
            <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
            <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-50 w-96 max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border/80 bg-popover p-5 text-popover-foreground shadow-xl outline-none">
              <AlertDialog.Title className="text-base font-semibold">
                {t("删除命令权限？")}
              </AlertDialog.Title>
              <AlertDialog.Description className="mt-1.5 text-sm leading-5 text-muted-foreground">
                {t("删除后，以下命令前缀将重新请求审批：")}
                <code className="mt-2 block font-mono text-xs text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {deletingRule?.command}
                </code>
              </AlertDialog.Description>
              <div className="mt-5 flex justify-end gap-2">
                <AlertDialog.Close
                  type="button"
                  disabled={isSaving}
                  className={buttonVariants({ variant: "outline" })}
                >
                  {t("取消")}
                </AlertDialog.Close>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={isSaving}
                  onClick={() => void confirmDeletion()}
                >
                  {isSaving ? <LoaderCircle className="animate-spin" /> : null}
                  {t("删除")}
                </Button>
              </div>
            </AlertDialog.Popup>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      </main>
    </div>
  );
}

function permissionErrorMessage(error: unknown): string {
  return error instanceof MeerkatApiError ? t(error.message) : t("命令权限操作失败，请稍后重试。");
}

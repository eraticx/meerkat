import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useState, type SetStateAction } from "react";
import { useShallow } from "zustand/react/shallow";
import { AlertCircle, LoaderCircle, Pencil, Plus, Trash2, X } from "lucide-react";

import type { Agent, AgentToolPolicy, CreateAgentRequest } from "@meerkat/protocol";

import { AgentToolPolicyField } from "@/features/settings/components/agent-tool-policy-field";
import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { Button, buttonVariants } from "@/components/ui/button";
import { createAgent, deleteAgent, listAgents, updateAgent } from "@/lib/api/agents";
import { MeerkatApiError } from "@meerkat/local-client";
import { t, useLocaleStore } from "@/lib/i18n";
import { useSettingsStore } from "@/features/settings/state/settings-store";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

/** @returns The Agent management workspace with CRUD dialogs. */
export function AgentSettingsPage() {
  useLocaleStore((state) => state.locale);
  const { agents, editingAgent, deletingAgent, isLoading, isSaving, error } = useSettingsStore(
    useShallow((state) => state.agent),
  );
  const setField = useSettingsStore((state) => state.setAgentField);
  const reset = useSettingsStore((state) => state.resetAgent);
  const setAgents = (update: SetStateAction<Agent[]>) => setField("agents", update);
  const setEditingAgent = (update: SetStateAction<Agent | "create" | null>) =>
    setField("editingAgent", update);
  const setDeletingAgent = (update: SetStateAction<Agent | null>) =>
    setField("deletingAgent", update);
  const setIsLoading = (value: boolean) => setField("isLoading", value);
  const setIsSaving = (value: boolean) => setField("isSaving", value);
  const setError = (update: SetStateAction<string | null>) => setField("error", update);

  useEffect(() => {
    reset();
    const controller = new AbortController();
    void listAgents(controller.signal)
      .then(setAgents)
      .catch((cause: unknown) => !controller.signal.aborted && setError(errorMessage(cause)))
      .finally(() => !controller.signal.aborted && setIsLoading(false));
    return () => {
      controller.abort();
      reset();
    };
  }, [reset]);

  const submit = async (values: CreateAgentRequest) => {
    if (!editingAgent || isSaving) return;
    setIsSaving(true);
    setError(null);
    try {
      const agent =
        editingAgent === "create"
          ? await createAgent(values)
          : await updateAgent(editingAgent.id, values);
      setAgents((current) =>
        editingAgent === "create"
          ? [...current, agent]
          : current.map((candidate) => (candidate.id === agent.id ? agent : candidate)),
      );
      setEditingAgent(null);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  };

  const confirmDeletion = async () => {
    if (!deletingAgent || isSaving) return;
    setIsSaving(true);
    setError(null);
    try {
      await deleteAgent(deletingAgent.id);
      setAgents((current) => current.filter(({ id }) => id !== deletingAgent.id));
      setDeletingAgent(null);
    } catch (cause) {
      setDeletingAgent(null);
      setError(errorMessage(cause));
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
          <h1 className="text-sm font-medium">{t("智能体管理")}</h1>
        </header>
        {error ? (
          <div className="flex items-center gap-2 border-y border-destructive/20 bg-destructive/8 px-4 py-2 text-sm text-destructive">
            <AlertCircle className="size-4" />
            <span className="min-w-0 flex-1 break-words">{error}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("关闭错误提示")}
              onClick={() => setError(null)}
            >
              <X />
            </Button>
          </div>
        ) : null}
        <section className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          <div className="mx-auto w-full max-w-4xl">
            <div className="flex h-14 items-center justify-between border-b">
              <h2 className="text-sm font-medium">{t("已配置智能体")}</h2>
              <Button disabled={isSaving} onClick={() => setEditingAgent("create")}>
                <Plus data-icon="inline-start" />
                {t("新增智能体")}
              </Button>
            </div>
            {isLoading ? (
              <div className="flex h-40 items-center justify-center">
                <LoaderCircle className="size-5 animate-spin" />
              </div>
            ) : (
              agents.map((agent) => (
                <div
                  key={agent.id}
                  className="flex min-w-0 items-center justify-between gap-6 border-b py-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate text-sm font-medium">{agent.name}</h3>
                      {agent.isDefault ? (
                        <span className="rounded-sm border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {t("默认")}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 truncate text-xs text-muted-foreground">
                      {agent.description || t("暂无描述")}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`${t("编辑")} ${agent.name}`}
                      onClick={() => setEditingAgent(agent)}
                    >
                      <Pencil />
                    </Button>
                    {!agent.isDefault ? (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-destructive"
                        aria-label={`${t("删除")} ${agent.name}`}
                        onClick={() => setDeletingAgent(agent)}
                      >
                        <Trash2 />
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
        <AgentFormDialog
          agent={editingAgent}
          isSaving={isSaving}
          onClose={() => setEditingAgent(null)}
          onSubmit={submit}
        />
        <DeleteAgentDialog
          agent={deletingAgent}
          isSaving={isSaving}
          onClose={() => setDeletingAgent(null)}
          onConfirm={confirmDeletion}
        />
      </main>
    </div>
  );
}

function AgentFormDialog({
  agent,
  isSaving,
  onClose,
  onSubmit,
}: {
  readonly agent: Agent | "create" | null;
  readonly isSaving: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (values: CreateAgentRequest) => void;
}) {
  const current = agent && agent !== "create" ? agent : null;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const [toolPolicy, setToolPolicy] = useState<AgentToolPolicy>({ mode: "all" });
  useEffect(() => {
    setName(current?.name ?? "");
    setDescription(current?.description ?? "");
    setPrompt(current?.prompt ?? "");
    setToolPolicy(current?.toolPolicy ?? { mode: "all" });
  }, [agent, current]);
  return (
    <Dialog.Root open={agent !== null} onOpenChange={(open) => !open && !isSaving && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-3rem)] w-[46rem] max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border/80 bg-popover p-5 text-popover-foreground shadow-xl outline-none">
          <Dialog.Title className="text-base font-semibold">
            {current ? t("编辑智能体") : t("新增智能体")}
          </Dialog.Title>
          <form
            className="mt-5 space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              onSubmit({
                name: name.trim(),
                description: description.trim(),
                prompt: prompt.trim(),
                toolPolicy,
              });
            }}
          >
            <label className="block space-y-1.5 text-sm">
              <span>{t("名称")}</span>
              <input
                required
                maxLength={50}
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20"
              />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span>{t("描述")}</span>
              <textarea
                maxLength={500}
                rows={3}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20"
              />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span>{t("提示词")}</span>
              <textarea
                maxLength={100000}
                rows={12}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-5 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20"
              />
            </label>
            <AgentToolPolicyField value={toolPolicy} disabled={isSaving} onChange={setToolPolicy} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={isSaving} onClick={onClose}>
                {t("取消")}
              </Button>
              <Button type="submit" disabled={isSaving || !name.trim()}>
                {isSaving ? <LoaderCircle className="animate-spin" /> : null}
                {t("保存")}
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DeleteAgentDialog({
  agent,
  isSaving,
  onClose,
  onConfirm,
}: {
  readonly agent: Agent | null;
  readonly isSaving: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog.Root
      open={agent !== null}
      onOpenChange={(open) => !open && !isSaving && onClose()}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-50 w-96 max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border/80 bg-popover p-5 text-popover-foreground shadow-xl outline-none">
          <AlertDialog.Title className="text-base font-semibold">
            {t("删除智能体？")}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-sm leading-5 text-muted-foreground">
            {`“${agent?.name}”${t("将被永久删除，其历史会话会改绑到默认智能体。")}`}
          </AlertDialog.Description>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Close
              disabled={isSaving}
              className={buttonVariants({ variant: "outline" })}
            >
              {t("取消")}
            </AlertDialog.Close>
            <Button variant="destructive" disabled={isSaving} onClick={onConfirm}>
              {t("删除")}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof MeerkatApiError ? t(error.message) : t("智能体操作失败，请稍后重试。");
}

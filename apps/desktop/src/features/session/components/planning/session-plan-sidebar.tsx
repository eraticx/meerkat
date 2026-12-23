import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoaderCircle, RefreshCw, X } from "lucide-react";
import { getSessionPlan } from "@meerkat/local-client";
import type {
  PlanExecutionDetails,
  SaveSessionPlanRequest,
  SessionPlan,
  SessionPlanDocument,
} from "@meerkat/protocol";
import { MarkdownContent } from "@/components/chat/markdown-content";
import { Button } from "@/components/ui/button";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import type { AddQuoteOptions } from "@/features/session/hooks/use-response-quotes";
import type { SessionPlanDraft } from "@/features/session/hooks/planning/use-session-plans";
import { t, useTranslation } from "@/lib/i18n";
import { ResponseSelectionMenu } from "@/features/session/components/conversation/response-selection-menu";
import { SessionPlanExecuteButton } from "./session-plan-execute-button";
import { useSessionStore } from "@/features/session/state/session-store";

const planQuoteBoundary = {
  textSelector: "[data-plan-quote-text]",
  containerSelector: "[data-plan-quote-text]",
  excludedSelector: "[data-response-quote-excluded]",
};

/** 正文首行已包含一级 Markdown 标题时不再重复渲染外层标题。 */
function hasLeadingHeading(content: string): boolean {
  return /^(?:\uFEFF)?\s*#[ \t]+\S/u.test(content);
}

/**
 * 预览和编辑同一份计划；保留冲突时的本地输入，实施前先保存编辑。
 * onAddQuote 仅将预览选区交给会话引用链路；quoteDisabled 独立于保存、实施的禁用状态。
 */
export function SessionPlanSidebar({
  sessionId,
  plan,
  executions,
  starting,
  drafts,
  disabled,
  quoteDisabled,
  onAddQuote,
  onFileLinkClick,
  onTitleChange,
  onSave,
  onExecute,
  onClose,
  onExecuted,
  registerCloseGuard,
  active = true,
}: {
  readonly sessionId: string;
  /** A card can open before its catalog page loads; the owned document is always read by exact ID. */
  readonly plan: Pick<SessionPlan, "id"> & Partial<SessionPlan>;
  readonly executions: readonly PlanExecutionDetails[];
  readonly starting: boolean;
  readonly drafts: Map<string, SessionPlanDraft>;
  readonly disabled: boolean;
  readonly quoteDisabled: boolean;
  readonly onAddQuote: (text: string, options?: AddQuoteOptions) => void;
  readonly onFileLinkClick?: (target: string) => boolean;
  readonly onTitleChange?: (title: string) => void;
  readonly onSave: (planId: string, value: SaveSessionPlanRequest) => Promise<SessionPlanDocument>;
  readonly onExecute: (planId: string, revision: string) => Promise<boolean>;
  readonly onClose: () => void;
  /** A completed execution bypasses discard protection; ordinary Tab closes use the registered guard. */
  readonly onExecuted?: () => void;
  readonly registerCloseGuard?: (guard: () => boolean) => () => void;
  readonly active?: boolean;
}) {
  useTranslation();
  const draftKey = `${sessionId}:${plan.id}`;
  const [editor, setEditor] = useState<SessionPlanDraft | null>(() => drafts.get(draftKey) ?? null);
  const [tab, setTab] = useState<"preview" | "edit">("preview");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const pending = useRef(false);
  const loaded = useRef<{ revision: string; updatedAt: string; refresh: number } | null>(null);
  const viewport = useRef<HTMLDivElement | null>(null);
  const dirty = Boolean(
    editor &&
    (editor.title !== editor.document.title || editor.content !== editor.document.content),
  );

  useEffect(() => {
    if (editor && dirty) drafts.set(draftKey, editor);
    else drafts.delete(draftKey);
  }, [editor, dirty, draftKey, drafts]);

  useEffect(() => {
    if (!active) return;
    if (
      loaded.current !== null &&
      loaded.current.revision === plan.revision &&
      loaded.current.updatedAt === plan.updatedAt &&
      loaded.current.refresh === refresh
    ) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void getSessionPlan(sessionId, plan.id, controller.signal)
      .then((document) => {
        if (controller.signal.aborted) return;
        loaded.current = { revision: document.revision, updatedAt: document.updatedAt, refresh };
        useSessionStore.getState().rememberPlan(sessionId, document);
        setEditor((previous) => {
          if (
            previous &&
            (previous.title !== previous.document.title ||
              previous.content !== previous.document.content)
          ) {
            if (previous.document.revision === document.revision) return previous;
            if (previous.title !== document.title || previous.content !== document.content)
              return { ...previous, stale: true };
          }
          return { document, title: document.title, content: document.content, stale: false };
        });
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [sessionId, plan.id, plan.revision, plan.updatedAt, refresh, active]);

  const discardAllowed = useCallback(
    () => !dirty || window.confirm(t("放弃未保存的计划修改？")),
    [dirty],
  );
  const allowClose = useCallback(() => {
    if (pending.current || starting || !discardAllowed()) return false;
    drafts.delete(draftKey);
    return true;
  }, [starting, discardAllowed, drafts, draftKey]);
  useLayoutEffect(() => registerCloseGuard?.(allowClose), [registerCloseGuard, allowClose]);
  const reload = () => {
    if (!discardAllowed() || pending.current) return;
    drafts.delete(draftKey);
    setEditor(null);
    setRefresh((value) => value + 1);
  };
  const save = async (execute: boolean) => {
    if (!editor || disabled || pending.current || editor.stale) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      const document = dirty
        ? await onSave(plan.id, {
            title: editor.title,
            content: editor.content,
            expectedRevision: editor.document.revision,
          })
        : editor.document;
      drafts.delete(draftKey);
      setEditor({ document, title: document.title, content: document.content, stale: false });
      if (execute && (await onExecute(plan.id, document.revision))) (onExecuted ?? onClose)();
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const invalid = !editor?.title.trim() || !editor.content.trim();
  const displayTitle = editor?.title.trim() || plan.title?.trim() || "";
  const fileName = editor?.document.fileName ?? plan.fileName;

  useEffect(() => {
    if (displayTitle) onTitleChange?.(displayTitle);
  }, [displayTitle, onTitleChange]);

  return (
    <>
      {/* 合并视图切换与操作到单行工具栏；标签页已展示计划标题，文件名仅作为悬停辅助信息。 */}
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3">
        <h2 className="sr-only">{t("会话计划")}</h2>
        <div className="flex min-w-0 items-center gap-2">
          <div
            className="inline-flex shrink-0 items-center rounded-md bg-muted/70 p-0.5"
            role="tablist"
            aria-label={t("计划视图")}
          >
            {(["preview", "edit"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                onClick={() => setTab(value)}
                className={`rounded-sm px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  tab === value
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t(value === "preview" ? "预览" : "编辑")}
              </button>
            ))}
          </div>
          {!registerCloseGuard && displayTitle ? (
            <p className="min-w-0 truncate text-xs font-medium text-foreground" data-locale-skip>
              {displayTitle}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            title={t("重新加载")}
            aria-label={t("重新加载")}
            disabled={saving}
            onClick={reload}
          >
            <RefreshCw />
          </Button>
          {!registerCloseGuard ? (
            <Button
              variant="ghost"
              size="icon-sm"
              title={t("关闭")}
              aria-label={t("关闭")}
              disabled={saving || starting}
              onClick={() => {
                if (allowClose()) onClose();
              }}
            >
              <X />
            </Button>
          ) : null}
        </div>
      </header>
      {error ? (
        <p role="alert" className="border-b px-4 py-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {editor?.stale ? (
        <p role="alert" className="border-b bg-amber-500/10 px-4 py-2 text-xs">
          {t("计划已更新。本地修改已保留，请复制需要的内容后重新加载。")}
        </p>
      ) : null}
      <div
        ref={viewport}
        className={`min-h-0 flex-1 overflow-y-auto ${tab === "preview" ? "bg-card dark:bg-background" : ""}`}
      >
        {loading && !editor ? (
          <div className="flex py-10">
            <LoaderCircle className="mx-auto size-5 animate-spin" aria-label={t("正在加载计划")} />
          </div>
        ) : editor ? (
          tab === "preview" ? (
            <div className="mx-auto max-w-3xl px-6 py-5 text-sm" data-plan-quote-text>
              {!hasLeadingHeading(editor.content) ? (
                <h1 className="mb-4 border-b border-border/60 pb-2.5 text-xl font-semibold tracking-tight text-foreground">
                  {editor.title}
                </h1>
              ) : null}
              <MarkdownContent
                text={editor.content}
                variant="document"
                {...(onFileLinkClick ? { onFileLinkClick } : {})}
              />
            </div>
          ) : (
            <div className="flex min-h-full flex-col gap-3 px-4 py-4">
              <label className="text-xs font-medium">
                {t("计划标题")}
                <input
                  value={editor.title}
                  maxLength={100}
                  disabled={disabled || saving}
                  onChange={(event) => setEditor({ ...editor, title: event.target.value })}
                  className="mt-1 block w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:border-ring disabled:opacity-60"
                />
              </label>
              <label className="flex min-h-80 flex-1 flex-col text-xs font-medium">
                {t("计划正文")}
                <textarea
                  value={editor.content}
                  disabled={disabled || saving}
                  onChange={(event) => setEditor({ ...editor, content: event.target.value })}
                  className="mt-1 min-h-80 w-full flex-1 resize-y rounded-md border bg-background p-3 font-mono text-xs leading-relaxed outline-none focus:border-ring disabled:opacity-60"
                />
              </label>
            </div>
          )
        ) : null}
      </div>
      {active && editor && tab === "preview" && !loading ? (
        <ResponseSelectionMenu
          viewport={viewport}
          disabled={quoteDisabled || saving}
          boundary={planQuoteBoundary}
          resetKey={editor.content}
          onAddQuote={onAddQuote}
        />
      ) : null}
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
        <span
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
          title={fileName}
        >
          {dirty ? <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" /> : null}
          {t(dirty ? "未保存修改" : "随会话删除")}
        </span>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || saving || loading || !dirty || invalid || editor?.stale}
            onClick={() => void save(false)}
          >
            {t(saving ? "保存中" : "保存")}
          </Button>
          <SessionPlanExecuteButton
            planId={plan.id}
            revision={editor?.document.revision ?? plan.revision ?? ""}
            executions={executions}
            starting={starting}
            dirty={dirty}
            disabled={disabled || saving || loading || !editor || invalid || editor.stale}
            onClick={() => void save(true)}
          />
        </div>
      </footer>
    </>
  );
}

import { useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ClipboardPaste,
  Copy,
  Eraser,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Plus,
  SquareTerminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { ResizeDivider } from "@/features/session/components/resize-divider";
import { useTranslation } from "@/lib/i18n";
import { requestTerminalClose, type TerminalWorkspace } from "./terminal-workspace";

const MIN_HEIGHT = 154;
const DEFAULT_HEIGHT = 260;
const CHAT_RESERVE = 280;

function Tool({
  label,
  icon: Icon,
  disabled,
  onClick,
}: {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
    >
      <Icon className="size-4" />
    </button>
  );
}

/** 底部终端面板只负责当前标签的显示、尺寸和焦点。切换路由或收起时保留工作区内的 Shell。 */
export function TerminalPanel({ workspace }: { readonly workspace: TerminalWorkspace }) {
  const { t } = useTranslation();
  const { group } = workspace;
  const active = group?.tabs.find((tab) => tab.key === group.active);
  const session = group?.visible ? active?.session : undefined;
  const container = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const [maximized, setMaximized] = useState(false);
  const [maxHeight, setMaxHeight] = useState(
    Math.max(MIN_HEIGHT, window.innerHeight - CHAT_RESERVE),
  );
  const actual = maximized ? maxHeight : Math.min(height, maxHeight);

  useLayoutEffect(() => {
    const parent = container.current?.parentElement;
    if (!parent) return;
    const observer = new ResizeObserver(() =>
      setMaxHeight(Math.max(MIN_HEIGHT, parent.clientHeight - CHAT_RESERVE)),
    );
    observer.observe(parent);
    return () => observer.disconnect();
  }, [group?.visible]);

  useLayoutEffect(() => {
    if (group?.visible) selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (session && viewport.current) return session.attach(viewport.current);
  }, [session, group?.visible, active?.key]);

  if (!group?.visible || !active) return null;
  const running = active.status === "running";
  const title = t("启动目录：{path}", { path: group.directory });
  return (
    <>
      <ResizeDivider
        horizontal
        label={t("调整终端高度")}
        value={actual}
        min={MIN_HEIGHT}
        max={maxHeight}
        onResize={(clientY) => {
          const bottom = container.current?.getBoundingClientRect().bottom ?? window.innerHeight;
          setMaximized(false);
          setHeight(Math.max(MIN_HEIGHT, Math.min(maxHeight, bottom - clientY)));
        }}
        onReset={() => {
          setMaximized(false);
          setHeight(DEFAULT_HEIGHT);
        }}
      />
      <section
        ref={container}
        style={{ height: actual }}
        aria-label={t("终端")}
        data-locale-skip
        className="flex min-w-0 shrink-0 flex-col border-t bg-background"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div className="flex h-10 shrink-0 items-center gap-1 px-2">
          <div
            role="tablist"
            aria-label={t("终端标签")}
            className="no-scrollbar flex min-w-0 flex-1 gap-0.5 overflow-x-auto"
          >
            {group.tabs.map((tab) => {
              const current = active === tab;
              const label = t("终端 {number}", { number: tab.number });
              return (
                <div
                  key={tab.key}
                  className={`flex shrink-0 items-center rounded-md text-xs ${current ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60"}`}
                >
                  <button
                    type="button"
                    ref={current ? selected : undefined}
                    role="tab"
                    aria-selected={current}
                    title={title}
                    className="flex h-7 items-center gap-1.5 rounded-md px-2"
                    onClick={() => {
                      if (current) session?.focus();
                      else workspace.activate(tab.key);
                    }}
                  >
                    {tab.status === "starting" ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <SquareTerminal className="size-3.5" />
                    )}
                    {label}
                    {tab.status === "exited" && (
                      <span className="text-muted-foreground">
                        {t("已退出 ({code})", { code: tab.exitCode ?? 0 })}
                      </span>
                    )}
                    {tab.status === "failed" && (
                      <span className="text-destructive">{t("启动失败")}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    title={t("关闭标签页：{title}", { title: label })}
                    aria-label={t("关闭标签页：{title}", { title: label })}
                    className="mr-1 rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                    onClick={() => void requestTerminalClose(group.key, tab)}
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
          <Tool label={t("新建终端")} icon={Plus} onClick={workspace.add} />
          <Tool
            label={t("复制选中内容")}
            icon={Copy}
            disabled={!session}
            onClick={() => void session?.copy()}
          />
          <Tool
            label={t("粘贴")}
            icon={ClipboardPaste}
            disabled={!running}
            onClick={() => void session?.paste()}
          />
          <Tool
            label={t("清屏")}
            icon={Eraser}
            disabled={!session}
            onClick={() => session?.clear()}
          />
          <Tool
            label={t(maximized ? "恢复终端高度" : "最大化终端")}
            icon={maximized ? Minimize2 : Maximize2}
            onClick={() => setMaximized(!maximized)}
          />
          <Tool label={t("收起终端")} icon={ChevronDown} onClick={workspace.toggle} />
        </div>
        {active.message && (
          <div
            className="flex items-center gap-2 bg-destructive/10 px-3 py-1 text-xs text-destructive"
            role="alert"
          >
            <span className="min-w-0 flex-1">{t(active.message)}</span>
            {active.status !== "failed" && (
              <Tool icon={X} label={t("关闭")} onClick={() => workspace.dismiss(active.key)} />
            )}
          </div>
        )}
        <div
          role="tabpanel"
          className="min-h-0 flex-1 border-t border-border/70 bg-surface-subtle px-2.5 py-1.5"
        >
          <div ref={viewport} className="h-full overflow-hidden" />
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-border/60 bg-background px-3 py-1 text-[11px] text-muted-foreground">
          <span title={title} className="min-w-0 flex-1 truncate" dir="auto">
            {title}
          </span>
          <span
            title={t("手动命令使用系统用户权限，不经过 AI 审批，也无法通过会话撤销。")}
            className="shrink-0"
          >
            {t("本机权限 · 无 AI 审批或撤销")}
          </span>
        </div>
      </section>
    </>
  );
}

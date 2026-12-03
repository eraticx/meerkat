import { Popover } from "@base-ui/react/popover";
import { useMemo } from "react";

import type { PiSessionEntry, PiUsage } from "@meerkat/protocol";

import { useTranslation } from "@/lib/i18n";
import { buildSessionBranch, type SessionView } from "@/features/session/state/session-store";

interface ContextUsagePopoverProps {
  /** 使用当前分支记录及后端计算的累计缓存率，避免历史分页影响命中率。 */
  readonly view: Pick<SessionView, "entries" | "leafId" | "cacheHitPercentage"> | null;
  readonly contextLength: number | undefined;
  readonly disabled: boolean;
}

interface ContextUsageStats {
  readonly contextTokens: number | null;
  readonly usagePercentage: number | null;
  readonly modelCallCount: number | null;
  readonly latestCacheRead: number | null;
  readonly latestCacheWrite: number | null;
}

/** Displays the active branch's context and prompt-cache usage without mutating the Session. */
export function ContextUsagePopover({ view, contextLength, disabled }: ContextUsagePopoverProps) {
  const { t, formatNumber } = useTranslation();
  const entries = view?.entries ?? [];
  const leafId = view?.leafId ?? null;
  const stats = useMemo(
    () => collectContextUsage(entries, leafId, contextLength),
    [contextLength, entries, leafId],
  );
  const formattedUsagePercentage = formatPercentage(stats.usagePercentage);

  return (
    <Popover.Root>
      <Popover.Trigger
        type="button"
        disabled={disabled}
        aria-label={t("查看上下文使用详情，当前使用率 {percentage}", {
          percentage: formattedUsagePercentage,
        })}
        className="flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2 text-[11px] font-medium text-muted-foreground tabular-nums outline-none transition-colors select-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40 data-popup-open:bg-muted data-popup-open:text-foreground"
      >
        <UsageGauge percentage={stats.usagePercentage} />
        <span>{formattedUsagePercentage}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 outline-hidden"
        >
          <Popover.Popup className="w-72 max-w-[calc(100vw-1rem)] rounded-md border border-border bg-popover p-3 text-popover-foreground shadow-md outline-hidden transition-[scale,opacity] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            <Popover.Title className="text-xs font-medium">{t("上下文使用")}</Popover.Title>
            <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs tabular-nums">
              <UsageRow
                label="Token"
                value={formatTokenUsage(stats.contextTokens, contextLength, formatNumber)}
              />
              <UsageRow label={t("使用率")} value={formattedUsagePercentage} />
              <UsageRow
                label={t("缓存率")}
                value={formatPercentage(view?.cacheHitPercentage ?? null)}
                title={t(
                  "从第二次成功模型调用起按输入 token 累计计算缓存命中率，首次调用不参与统计",
                )}
              />
              <UsageRow
                label={t("模型调用")}
                value={
                  stats.modelCallCount === null
                    ? "--"
                    : t("{count} 次", { count: formatNumber(stats.modelCallCount) })
                }
              />
              <UsageRow
                label={t("最近缓存读取")}
                value={formatTokenCount(stats.latestCacheRead, formatNumber)}
              />
              <UsageRow
                label={t("最近缓存写入")}
                value={formatTokenCount(stats.latestCacheWrite, formatNumber)}
              />
            </dl>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function UsageRow({
  label,
  value,
  title,
}: {
  readonly label: string;
  readonly value: string;
  readonly title?: string;
}) {
  return (
    <>
      <dt className="text-muted-foreground" title={title}>
        {label}
      </dt>
      <dd className="min-w-0 text-right">{value}</dd>
    </>
  );
}

/** Aggregates provider-reported usage for the active Session branch. */
function collectContextUsage(
  entries: readonly PiSessionEntry[],
  leafId: string | null,
  contextLength: number | undefined,
): ContextUsageStats {
  const branch = buildSessionBranch(entries, leafId);
  const assistantMessages = branch.flatMap((entry) =>
    entry.type === "message" && entry.message.role === "assistant" ? [entry.message] : [],
  );
  const latestUsage = assistantMessages.at(-1)?.usage ?? null;
  const contextUsage = contextUsageAfterLatestCompaction(branch);

  return {
    contextTokens: contextUsage?.totalTokens ?? null,
    usagePercentage: percentage(contextUsage?.totalTokens, contextLength),
    modelCallCount: assistantMessages.length > 0 ? assistantMessages.length : null,
    latestCacheRead: latestUsage?.cacheRead ?? null,
    latestCacheWrite: latestUsage?.cacheWrite ?? null,
  };
}

/** Returns the latest valid assistant usage only when it belongs to the post-compaction context. */
function contextUsageAfterLatestCompaction(entries: readonly PiSessionEntry[]): PiUsage | null {
  const latestCompactionIndex = entries.findLastIndex(({ type }) => type === "compaction");
  for (let index = entries.length - 1; index > latestCompactionIndex; index -= 1) {
    const entry = entries[index];
    if (
      entry?.type === "message" &&
      entry.message.role === "assistant" &&
      entry.message.stopReason !== "aborted" &&
      entry.message.stopReason !== "error" &&
      entry.message.usage.totalTokens > 0
    ) {
      return entry.message.usage;
    }
  }
  return null;
}

function percentage(value: number | undefined, total: number | undefined): number | null {
  if (value === undefined || total === undefined || total <= 0) return null;
  return Math.min(100, Math.round((value / total) * 100));
}

function formatTokenUsage(
  value: number | null,
  total: number | undefined,
  formatNumber: (value: number) => string,
): string {
  return `${value === null ? "--" : formatNumber(value)} / ${
    total === undefined ? "--" : formatNumber(total)
  } Token`;
}

function formatTokenCount(value: number | null, formatNumber: (value: number) => string): string {
  return value === null ? "--" : `${formatNumber(value)} Token`;
}

function formatPercentage(value: number | null): string {
  return value === null ? "--" : `${value}%`;
}

/** Renders context usage as a compact circular progress indicator. */
function UsageGauge({ percentage }: { readonly percentage: number | null }) {
  const radius = 5;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset =
    percentage === null ? circumference : circumference * (1 - percentage / 100);

  return (
    <svg className="size-3.5 shrink-0 -rotate-90" viewBox="0 0 14 14" aria-hidden="true">
      <circle
        cx="7"
        cy="7"
        r={radius}
        className="stroke-muted-foreground/30"
        strokeWidth="1.8"
        fill="transparent"
      />
      {percentage === null ? null : (
        <circle
          cx="7"
          cy="7"
          r={radius}
          className="stroke-amber-600/90 transition-all duration-300 dark:stroke-amber-400"
          strokeWidth="1.8"
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap="round"
          fill="transparent"
        />
      )}
    </svg>
  );
}

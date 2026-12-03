import type { ProjectChangeKind } from "@meerkat/protocol";

import { t } from "@/lib/i18n";

const CHANGE_KINDS: Record<ProjectChangeKind, { readonly label: string; readonly color: string }> =
  {
    added: { label: "新增", color: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
    modified: { label: "修改", color: "bg-amber-500/10 text-amber-700 dark:text-amber-300" },
    deleted: { label: "删除", color: "bg-red-500/10 text-red-700 dark:text-red-300" },
    renamed: { label: "重命名", color: "bg-sky-500/10 text-sky-700 dark:text-sky-300" },
    copied: { label: "复制", color: "bg-sky-500/10 text-sky-700 dark:text-sky-300" },
    conflicted: { label: "冲突", color: "bg-red-500/10 text-red-700 dark:text-red-300" },
  };

/** Labels the file change consistently in response cards, file lists and operation details. */
export function ResponseFileChangeBadge({ kind }: { readonly kind: ProjectChangeKind }) {
  const change = CHANGE_KINDS[kind];
  return (
    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${change.color}`}>
      {t(change.label)}
    </span>
  );
}

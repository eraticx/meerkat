import type { ProjectChangeKind } from "@meerkat/protocol";

import { t } from "@/lib/i18n";

const CHANGE_KINDS: Record<ProjectChangeKind, { readonly label: string; readonly color: string }> =
  {
    added: { label: "新增", color: "bg-success/12 text-success" },
    modified: { label: "修改", color: "bg-warning/15 text-warning" },
    deleted: { label: "删除", color: "bg-destructive/12 text-destructive" },
    renamed: { label: "重命名", color: "bg-info/12 text-info" },
    copied: { label: "复制", color: "bg-info/12 text-info" },
    conflicted: { label: "冲突", color: "bg-destructive/12 text-destructive" },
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

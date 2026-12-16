import { AlertDialog } from "@base-ui/react/alert-dialog";
import { LoaderCircle } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import type { DeletingProviderState } from "@/features/settings/state/settings-store";
import { t, useLocaleStore } from "@/lib/i18n";

interface ProviderDeleteDialogProps {
  readonly target: DeletingProviderState | null;
  /** Whether deleting this provider also resets the quick-task model to automatic. */
  readonly usedForQuickTasks: boolean;
  readonly isSaving: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}

/**
 * Confirms destructive removal of one provider, its credential and configured models.
 *
 * @param props - Selected provider, pending state and controlled dialog actions.
 * @returns A modal confirmation dialog, closed when no provider is selected.
 */
export function ProviderDeleteDialog({
  target,
  usedForQuickTasks,
  isSaving,
  onClose,
  onConfirm,
}: ProviderDeleteDialogProps) {
  useLocaleStore((state) => state.locale);
  return (
    <AlertDialog.Root
      open={target !== null}
      onOpenChange={(open) => !open && !isSaving && onClose()}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-50 w-96 max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border/80 bg-popover p-5 text-popover-foreground shadow-xl outline-none">
          <AlertDialog.Title className="text-base font-semibold">
            {t("删除提供商？")}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-sm leading-5 text-muted-foreground">
            {target?.kind === "unavailable"
              ? t("将永久删除“{name}”的提供商配置，包括凭证和模型。", {
                  name: target.provider.name ?? t("未命名提供商"),
                })
              : t("“{name}”的凭证和 {count} 个模型将被永久删除。已经开始的回复不受影响。", {
                  name: target?.provider.name ?? "",
                  count: target?.provider.models.length ?? 0,
                })}
            {usedForQuickTasks ? (
              <span className="mt-2 block">{t("该模型用于快速任务，删除后将恢复自动选择")}</span>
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

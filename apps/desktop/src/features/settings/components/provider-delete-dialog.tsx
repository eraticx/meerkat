import { AlertDialog } from "@base-ui/react/alert-dialog";
import { LoaderCircle } from "lucide-react";

import type { ModelProvider } from "@meerkat/protocol";

import { Button, buttonVariants } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";

interface ProviderDeleteDialogProps {
  readonly provider: ModelProvider | null;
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
  provider,
  usedForQuickTasks,
  isSaving,
  onClose,
  onConfirm,
}: ProviderDeleteDialogProps) {
  useLocaleStore((state) => state.locale);
  return (
    <AlertDialog.Root
      open={provider !== null}
      onOpenChange={(open) => !open && !isSaving && onClose()}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-50 w-96 max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 rounded-md border bg-background p-5 text-foreground shadow-lg outline-none">
          <AlertDialog.Title className="text-base font-semibold">
            {t("删除提供商？")}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-sm leading-5 text-muted-foreground">
            {t("“{name}”的凭证和 {count} 个模型将被永久删除。已经开始的回复不受影响。", {
              name: provider?.name ?? "",
              count: provider?.models.length ?? 0,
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

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { LoaderCircle } from "lucide-react";

import type { ModelProviderModel } from "@meerkat/protocol";

import { Button, buttonVariants } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";

/** Confirms model deletion and explains when it also restores automatic quick-task selection. */
export function DeleteModelDialog({
  model,
  usedForQuickTasks,
  isSaving,
  onClose,
  onConfirm,
}: {
  readonly model: ModelProviderModel | null;
  readonly usedForQuickTasks: boolean;
  readonly isSaving: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  useLocaleStore((state) => state.locale);
  return (
    <AlertDialog.Root
      open={model !== null}
      onOpenChange={(open) => !open && !isSaving && onClose()}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-50 w-96 max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border/80 bg-popover p-5 text-popover-foreground shadow-xl outline-none">
          <AlertDialog.Title className="text-base font-semibold">
            {t("删除模型？")}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-1.5 text-sm leading-5 text-muted-foreground">
            {`“${model?.label}”${t("将从该提供商中永久删除。")}`}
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

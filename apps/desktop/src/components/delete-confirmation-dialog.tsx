import { useRef } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useTranslation } from "@/lib/i18n";

interface DeleteConfirmationDialogProps {
  readonly title: string;
  readonly description: string;
  readonly actionLabel?: string | undefined;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/**
 * 展示一次删除确认，默认聚焦取消，按 Esc 同样调用 onCancel。
 * @param props 确认文案和动作。调用者选择删除目标时挂载，结束确认时卸载。
 * @returns 应用内的删除确认框。
 */
export function DeleteConfirmationDialog({
  title,
  description,
  actionLabel,
  onCancel,
  onConfirm,
}: DeleteConfirmationDialogProps) {
  const { t } = useTranslation();
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent initialFocus={cancelRef}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelRef} type="button">
            {t("取消")}
          </AlertDialogCancel>
          <AlertDialogAction type="button" variant="destructive" onClick={onConfirm}>
            {actionLabel ?? t("删除")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

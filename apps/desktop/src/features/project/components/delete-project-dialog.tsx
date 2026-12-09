import type { Project } from "@meerkat/protocol";

import { DeleteConfirmationDialog } from "@/components/delete-confirmation-dialog";
import { useTranslation } from "@/lib/i18n";

interface DeleteProjectDialogProps {
  readonly project: Project | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/**
 * 确认删除选中的项目及其会话，显示项目名称和删除后果。
 * @param props 待确认的项目、取消与确认回调。
 * @returns 应用内的项目删除确认框。项目为空时不渲染。
 */
export function DeleteProjectDialog({ project, onCancel, onConfirm }: DeleteProjectDialogProps) {
  const { t } = useTranslation();
  if (!project) return null;

  return (
    <DeleteConfirmationDialog
      title={t("删除项目「{name}」？", { name: project.name })}
      description={t("该项目下的所有对话将被永久删除，本地项目文件会保留。")}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

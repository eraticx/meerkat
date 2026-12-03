import {
  canvasDefinitionSchema,
  canvasLayoutSchema,
  compactUuidSchema,
  type CanvasDefinition,
  type CanvasLayout,
} from "@meerkat/protocol";

/** 仅暂存未保存部分，原版本用于重开冲突检查；保存成功即移除。 */
export interface CanvasDraftBackup {
  workflowId: string;
  definitionRevision: number;
  definition: CanvasDefinition | null;
  layout: CanvasLayout | null;
}
const key = (projectId: string) =>
  `meerkat.video-canvas.draft.v1.${import.meta.env.MODE}.${projectId}`;

/** 只备份尚未保存的创作草稿；重开后仍须核对服务端工作流及版本，不作为执行事实源。 */
export function readCanvasDraftBackup(projectId: string): CanvasDraftBackup | null {
  const content = localStorage.getItem(key(projectId));
  if (content === null) return null;
  try {
    const value: unknown = JSON.parse(content);
    if (
      !value ||
      typeof value !== "object" ||
      !("workflowId" in value) ||
      !("definitionRevision" in value) ||
      !("definition" in value) ||
      !("layout" in value) ||
      typeof value.definitionRevision !== "number" ||
      !Number.isSafeInteger(value.definitionRevision) ||
      value.definitionRevision < 1
    )
      throw new Error("invalid backup");
    return {
      workflowId: compactUuidSchema.parse(value.workflowId),
      definitionRevision: value.definitionRevision,
      definition: value.definition === null ? null : canvasDefinitionSchema.parse(value.definition),
      layout: value.layout === null ? null : canvasLayoutSchema.parse(value.layout),
    };
  } catch {
    throw new Error("未保存草稿的本地备份已损坏，请先保留本地数据；选择服务端版本会丢弃此备份。");
  }
}

/** 每次编辑同步写入，避免自动保存等待期间切换路由丢失输入；保存完成后移除备份。 */
export function writeCanvasDraftBackup(projectId: string, backup: CanvasDraftBackup | null): void {
  if (!backup) localStorage.removeItem(key(projectId));
  else localStorage.setItem(key(projectId), JSON.stringify(backup));
}

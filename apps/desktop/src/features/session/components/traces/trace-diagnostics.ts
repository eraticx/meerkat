import { t } from "@/lib/i18n";

/** Returns localized labels only for the failure stages emitted by Backend. */
export function traceFailureStageLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  switch (value) {
    case "entry_persistence":
      return t("会话记录写入");
    case "model_dispatch":
      return t("模型请求分发");
    case "model_output":
      return t("模型输出处理");
    case "tool_dispatch":
      return t("工具调用分发");
    case "stream_persistence":
      return t("模型输出持久化");
    case "tool_execution":
      return t("工具执行");
    case "run_control":
      return t("Run 控制");
    case "run_finalization":
      return t("Run 收尾");
    case "tool_recovery":
      return t("工具恢复");
    case "runtime_event":
      return t("运行时事件处理");
    default:
      return null;
  }
}

/** Returns a concise, safe diagnostic for known failure categories. */
export function traceFailureKindLabel(value: unknown): string | null {
  if (value === "TOOL_DISPATCH_NOT_STARTED") return t("模型已请求工具，但工具尚未开始执行");
  if (value === "UNCLASSIFIED") return t("未分类错误");
  if (value === "CODED_ERROR") return t("发生带错误码的异常");
  return null;
}

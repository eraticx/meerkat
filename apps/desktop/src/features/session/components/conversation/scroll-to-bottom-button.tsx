import { ArrowDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

interface ScrollToBottomButtonProps {
  readonly onClick: () => void;
  readonly avoidTaskBadge: boolean;
}

/**
 * 提供从历史消息快速返回最新消息的入口。
 * @param props - 点击回调与任务徽标避让开关；有徽标时提高按钮位置。
 * @returns 消息区底部的浮动返回按钮。
 */
export function ScrollToBottomButton({ onClick, avoidTaskBadge }: ScrollToBottomButtonProps) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      title={t("跳到最新消息")}
      aria-label={t("跳到最新消息")}
      className={`absolute left-1/2 z-20 -translate-x-1/2 rounded-full bg-background shadow-md ${avoidTaskBadge ? "bottom-14" : "bottom-4"}`}
      onClick={onClick}
    >
      <ArrowDown />
    </Button>
  );
}

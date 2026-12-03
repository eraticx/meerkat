import { ArrowLeft, ArrowRight } from "lucide-react";

import { useAppNavigation } from "@/components/app-navigation-provider";
import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";

/** 在所有页面共用的标题栏位置显示历史导航；禁用按钮仍避开窗口拖拽区域。 */
export function TitlebarNavigation() {
  useLocaleStore((state) => state.locale);
  const { canGoBack, canGoForward, goBack, goForward } = useAppNavigation();

  return (
    <nav className="titlebar-navigation" aria-label={t("页面导航")}>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="pointer-events-auto text-muted-foreground disabled:pointer-events-auto disabled:opacity-30"
        title={t("返回")}
        aria-label={t("返回")}
        disabled={!canGoBack}
        onClick={goBack}
      >
        <ArrowLeft className="size-[18px]" aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="pointer-events-auto text-muted-foreground disabled:pointer-events-auto disabled:opacity-30"
        title={t("前进")}
        aria-label={t("前进")}
        disabled={!canGoForward}
        onClick={goForward}
      >
        <ArrowRight className="size-[18px]" aria-hidden="true" />
      </Button>
    </nav>
  );
}

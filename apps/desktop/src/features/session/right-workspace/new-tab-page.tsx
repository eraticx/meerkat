import { t, useTranslation } from "@/lib/i18n";
import type { RightTabPageProps } from "./types";

/** Registry-driven launcher; pages that require entity parameters are opened by their business entry points. */
export function NewTabPage({ definitions, context, tab, openTab }: RightTabPageProps) {
  useTranslation();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <h2 className="mb-4 text-sm font-medium">{t("选择功能页面")}</h2>
      <div className="flex flex-col gap-2">
        {definitions.map((definition) => {
          const request = definition.launcher;
          if (!request) return null;
          const reason = definition.unavailable?.(context);
          const Icon = definition.icon;
          return (
            <button
              key={request.kind}
              type="button"
              disabled={Boolean(reason)}
              title={reason ? t(reason) : t(definition.label)}
              className="flex items-center gap-3 rounded-lg border p-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => openTab(request, tab.id)}
            >
              <Icon className="size-5 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{t(definition.label)}</span>
                {reason ? (
                  <span className="mt-1 block text-xs text-muted-foreground">{t(reason)}</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

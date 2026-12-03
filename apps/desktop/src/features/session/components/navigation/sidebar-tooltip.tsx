import type { ReactElement } from "react";
import { Tooltip } from "@base-ui/react/tooltip";

/** Shows a promptly positioned hint for an icon button in the session sidebar. */
export function SidebarTooltip({
  label,
  trigger,
}: {
  readonly label: string;
  readonly trigger: ReactElement;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger delay={150} render={trigger} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-50 pointer-events-none">
          <Tooltip.Popup className="rounded border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm">
            {label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

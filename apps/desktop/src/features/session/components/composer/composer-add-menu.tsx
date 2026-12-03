import { Menu } from "@base-ui/react/menu";
import {
  Check,
  ClipboardList,
  Image,
  ImagePlus,
  Minimize2,
  Plug,
  Plus,
  RotateCcw,
  Sparkles,
} from "lucide-react";

import type { SlashCommandItem } from "@meerkat/protocol";

import type { SlashCommandStatus } from "@/features/session/components/composer/slash-command-menu";
import { t, useLocaleStore } from "@/lib/i18n";

interface ComposerAddMenuProps {
  readonly commands: readonly SlashCommandItem[];
  readonly status: SlashCommandStatus;
  readonly disabled: boolean;
  readonly commandsDisabled: boolean;
  readonly imageMode: boolean;
  readonly imageDisabledReason: string | null;
  readonly uploadDisabled: boolean;
  readonly onToggleImage: () => void;
  readonly onOpen: () => void;
  readonly onUploadImage: () => void;
  readonly onSelect: (command: SlashCommandItem) => void;
}

const ITEM_CLASS_NAME =
  "flex w-full cursor-default items-center gap-2 rounded-sm px-2 py-2 text-left outline-none select-none data-disabled:opacity-40 data-highlighted:bg-accent data-highlighted:text-accent-foreground";
const HEADING_CLASS_NAME = "px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground";

/** 添加菜单提供显式图片用途；图片模式仅保留上传和用途切换，不插入技能或指令。 */
export function ComposerAddMenu({
  commands,
  status,
  disabled,
  commandsDisabled,
  imageMode,
  imageDisabledReason,
  uploadDisabled,
  onToggleImage,
  onOpen,
  onUploadImage,
  onSelect,
}: ComposerAddMenuProps) {
  useLocaleStore((state) => state.locale);
  const groups = [
    { kind: "internal", label: t("功能") },
    { kind: "skill", label: t("技能") },
    { kind: "mcp", label: "MCP" },
  ] as const;

  return (
    <Menu.Root
      modal={false}
      disabled={disabled}
      onOpenChange={(open) => {
        if (open) onOpen();
      }}
    >
      <Menu.Trigger
        type="button"
        disabled={disabled}
        title={t("插入内容")}
        aria-label={t("插入内容")}
        className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border/60 bg-muted/20 text-muted-foreground outline-none transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-40 data-popup-open:bg-muted/40"
      >
        <Plus className="size-3.5" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 outline-hidden"
        >
          <Menu.Popup className="max-h-[min(24rem,var(--available-height))] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-md border bg-popover p-1 text-popover-foreground shadow-md outline-none">
            <Menu.Item
              label={t("制作图片")}
              disabled={Boolean(imageDisabledReason)}
              title={imageDisabledReason ? t(imageDisabledReason) : undefined}
              className={ITEM_CLASS_NAME}
              onClick={onToggleImage}
            >
              <Image className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 text-sm">{t("制作图片")}</span>
              {imageMode ? <Check className="size-4" /> : null}
            </Menu.Item>
            {imageDisabledReason ? (
              <p className="px-2 pb-2 text-xs text-muted-foreground">{t(imageDisabledReason)}</p>
            ) : null}
            {groups
              .filter(({ kind }) => !imageMode || kind === "internal")
              .map(({ kind, label }) => {
                const items = imageMode ? [] : commands.filter((command) => command.kind === kind);
                return (
                  <Menu.Group key={kind}>
                    <Menu.GroupLabel className={HEADING_CLASS_NAME}>{label}</Menu.GroupLabel>
                    {kind === "internal" ? (
                      <Menu.Item
                        label={t("上传图片")}
                        disabled={uploadDisabled}
                        className={ITEM_CLASS_NAME}
                        onClick={onUploadImage}
                      >
                        <ImagePlus className="size-4 shrink-0 text-muted-foreground" />
                        <span className="text-sm">{t("上传图片")}</span>
                      </Menu.Item>
                    ) : null}
                    {items.map((command) => {
                      const Icon =
                        kind === "internal"
                          ? command.id === "compact"
                            ? Minimize2
                            : command.id === "plan"
                              ? ClipboardList
                              : RotateCcw
                          : kind === "mcp"
                            ? Plug
                            : Sparkles;
                      const name =
                        command.kind === "internal"
                          ? command.id === "new"
                            ? t("新建会话")
                            : command.id === "plan"
                              ? t("计划模式")
                              : t("压缩上下文")
                          : command.name;
                      const description =
                        command.kind === "internal" ? t(command.description) : command.description;
                      return (
                        <Menu.Item
                          key={`${command.kind}:${command.id}`}
                          label={name}
                          disabled={commandsDisabled}
                          className={ITEM_CLASS_NAME}
                          onClick={() => onSelect(command)}
                        >
                          <Icon className="size-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0">
                            <span className="block truncate text-sm" title={name}>
                              {name}
                            </span>
                            <span
                              className="block truncate text-xs text-muted-foreground"
                              title={description}
                            >
                              {description}
                            </span>
                          </span>
                        </Menu.Item>
                      );
                    })}
                    {!imageMode &&
                    (status !== "ready" || (kind !== "internal" && items.length === 0)) ? (
                      <div
                        className={`px-2 py-2 text-xs ${status === "error" ? "text-destructive" : "text-muted-foreground"}`}
                      >
                        {status === "loading"
                          ? t("正在加载指令")
                          : status === "error"
                            ? t("无法读取指令")
                            : kind === "skill"
                              ? t("暂无可用技能")
                              : t("暂无可用 MCP")}
                      </div>
                    ) : null}
                  </Menu.Group>
                );
              })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

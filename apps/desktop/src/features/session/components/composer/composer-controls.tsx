import { Menu } from "@base-ui/react/menu";
import { useEffect, useRef, useState } from "react";
import { Bot, Check, ChevronDown, ChevronRight, Shield } from "lucide-react";

import type {
  Agent,
  LastUsedModel,
  ModelProvider,
  ModelProviderModel,
  PermissionMode,
  PiThinkingLevel,
} from "@meerkat/protocol";

import { t } from "@/lib/i18n";
import { formatModelLabel } from "@/lib/model-endpoints";

interface ComposerControlsProps {
  /** 是否显示权限切换入口；图片创作隐藏此控件，默认显示。 */
  readonly showPermissionControl?: boolean;
  readonly permissionMode: PermissionMode;
  readonly onPermissionModeChange: (mode: PermissionMode) => void;
  readonly permissionDisabled: boolean;
  readonly agents: readonly Agent[];
  readonly selectedAgentId: string | null;
  readonly onAgentChange: (agentId: string) => void;
  readonly agentDisabled: boolean;
}

/** 会话模型与推理强度的受控状态；切换回调由工作区负责持久化及失败回滚。 */
interface ComposerModelSelectorProps {
  /** 模型用途标签；提供时显示于触发器并用于菜单名称，省略时保留普通会话展示。 */
  readonly label?: string;
  readonly availableModels: readonly {
    readonly provider: ModelProvider;
    readonly model: ModelProviderModel;
  }[];
  readonly modelSelection: LastUsedModel | null;
  readonly onModelChange: (selection: LastUsedModel) => void;
  /** null leaves a new Session's level to Pi's default. */
  readonly thinkingLevel: PiThinkingLevel | null;
  readonly thinkingLevels: readonly PiThinkingLevel[];
  readonly onThinkingChange: (level: PiThinkingLevel) => void;
  readonly disabled: boolean;
}

const THINKING_LEVEL_LABELS: Record<PiThinkingLevel, string> = {
  off: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中等",
  high: "高",
  xhigh: "极高",
  max: "最大",
};

/**
 * 输入框底部的智能体与权限控制栏，可按工作区需要隐藏权限切换入口。
 */
export function ComposerControls({
  showPermissionControl = true,
  permissionMode,
  onPermissionModeChange,
  permissionDisabled,
  agents,
  selectedAgentId,
  onAgentChange,
  agentDisabled,
}: ComposerControlsProps) {
  const [activeMenu, setActiveMenu] = useState<"permission" | "agent" | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setActiveMenu(null);
      }
    }
    if (activeMenu === "permission" || activeMenu === "agent") {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [activeMenu]);

  const currentAgent = agents.find((a) => a.id === selectedAgentId);

  return (
    <div ref={containerRef} className="relative flex flex-wrap items-center gap-2 text-xs">
      {/* 权限模式选择 */}
      {showPermissionControl ? (
        <div className="relative">
          <button
            type="button"
            disabled={permissionDisabled}
            onClick={() => setActiveMenu(activeMenu === "permission" ? null : "permission")}
            className="flex h-7 items-center gap-1.5 rounded-full border border-border/60 bg-muted/20 px-2.5 py-1 text-muted-foreground hover:bg-muted/40 hover:text-foreground disabled:opacity-50 transition-colors select-none"
          >
            <Shield
              className={`size-3.5 ${
                permissionMode === "full-access"
                  ? "text-red-500 dark:text-red-400"
                  : "text-emerald-500"
              }`}
            />
            <span className="font-medium text-[11px]">
              {permissionMode === "full-access" ? "完全访问" : "自动审批"}
            </span>
            <ChevronDown className="size-3 opacity-60" />
          </button>

          {activeMenu === "permission" ? (
            <div className="absolute bottom-full left-0 mb-1.5 z-30 w-36 rounded-lg border border-border bg-popover p-1 shadow-md text-popover-foreground animate-in fade-in-50 zoom-in-95">
              <button
                type="button"
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
                onClick={() => {
                  onPermissionModeChange("auto-approve");
                  setActiveMenu(null);
                }}
              >
                <span className="flex items-center gap-1.5">
                  <Shield className="size-3 text-emerald-500" />
                  自动审批
                </span>
                {permissionMode === "auto-approve" ? (
                  <Check className="size-3 text-primary" />
                ) : null}
              </button>
              <button
                type="button"
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
                onClick={() => {
                  onPermissionModeChange("full-access");
                  setActiveMenu(null);
                }}
              >
                <span className="flex items-center gap-1.5">
                  <Shield className="size-3 text-red-500" />
                  完全访问
                </span>
                {permissionMode === "full-access" ? (
                  <Check className="size-3 text-primary" />
                ) : null}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 智能体选择 */}
      <div className="relative">
        <button
          type="button"
          disabled={agentDisabled}
          onClick={() => setActiveMenu(activeMenu === "agent" ? null : "agent")}
          className="flex h-7 items-center gap-1.5 rounded-full border border-border/60 bg-muted/20 px-2.5 py-1 text-muted-foreground hover:bg-muted/40 hover:text-foreground disabled:opacity-50 transition-colors select-none"
        >
          <Bot className="size-3.5 text-muted-foreground" />
          <span className="font-medium text-[11px] max-w-28 truncate">
            {currentAgent?.name ?? "默认智能体"}
          </span>
          <ChevronDown className="size-3 opacity-60" />
        </button>

        {activeMenu === "agent" ? (
          <div className="absolute bottom-full left-0 mb-1.5 z-30 max-h-56 w-44 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-md text-popover-foreground animate-in fade-in-50 zoom-in-95">
            {agents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
                onClick={() => {
                  onAgentChange(agent.id);
                  setActiveMenu(null);
                }}
              >
                <span className="truncate">{agent.name}</span>
                {agent.id === selectedAgentId ? (
                  <Check className="size-3 text-primary shrink-0" />
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 输入框底部的会话模型与推理强度选择器；可选用途标签区分图片模式中的对话模型。
 * 选择仅通知工作区回调；禁用时关闭菜单并阻止切换。
 */
export function ComposerModelSelector({
  label,
  availableModels,
  modelSelection,
  onModelChange,
  thinkingLevel,
  thinkingLevels,
  onThinkingChange,
  disabled,
}: ComposerModelSelectorProps) {
  const [open, setOpen] = useState(false);

  const selected = availableModels.find(
    (m) => m.provider.id === modelSelection?.providerId && m.model.id === modelSelection?.modelId,
  );
  const currentModelLabel = selected
    ? formatModelLabel(selected.model, selected.provider.models)
    : (modelSelection?.modelId ?? "选择模型");

  const thinkingLabel = thinkingLevel === null ? "默认" : THINKING_LEVEL_LABELS[thinkingLevel];
  const modelMenuLabel = label ?? "模型";
  const modelAriaLabel =
    thinkingLevels.length > 0
      ? label
        ? `${label}：${t("{model}，推理强度：{effort}", {
            model: currentModelLabel,
            effort: thinkingLabel,
          })}`
        : `模型与推理强度：${currentModelLabel}，${thinkingLabel}`
      : `${modelMenuLabel}：${currentModelLabel}`;
  const modelGroups = new Map<
    string,
    {
      provider: ModelProvider;
      models: ComposerModelSelectorProps["availableModels"][number]["model"][];
    }
  >();
  for (const { provider, model } of availableModels) {
    const group = modelGroups.get(provider.id);
    if (group) group.models.push(model);
    else modelGroups.set(provider.id, { provider, models: [model] });
  }

  return (
    <Menu.Root modal={false} disabled={disabled} open={open && !disabled} onOpenChange={setOpen}>
      <Menu.Trigger
        type="button"
        disabled={disabled}
        aria-label={modelAriaLabel}
        className="flex h-7 shrink-0 items-center gap-2 rounded-full border border-border/60 bg-muted/20 px-2.5 text-[11px] font-medium text-muted-foreground outline-none transition-colors select-none hover:bg-muted/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 data-popup-open:bg-muted/40"
      >
        {label ? <span className="shrink-0">{label}</span> : null}
        <span className="max-w-32 truncate" title={currentModelLabel}>
          {currentModelLabel}
        </span>
        {thinkingLevels.length > 0 ? (
          <>
            <span aria-hidden="true" className="h-3 w-px bg-border/80" />
            <span>{thinkingLabel}</span>
          </>
        ) : null}
        <ChevronDown className="size-3 shrink-0 opacity-60" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          side="top"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 outline-hidden"
        >
          <Menu.Popup className="max-h-[var(--available-height)] w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-md outline-hidden">
            <Menu.SubmenuRoot>
              <Menu.SubmenuTrigger
                label={modelMenuLabel}
                openOnHover
                className="flex cursor-default items-center gap-3 rounded-lg px-3 py-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-popup-open:bg-accent data-popup-open:text-accent-foreground"
              >
                <span className="shrink-0 font-medium">{modelMenuLabel}</span>
                <span
                  className="ml-auto min-w-0 truncate text-muted-foreground"
                  title={currentModelLabel}
                >
                  {currentModelLabel}
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Menu.SubmenuTrigger>
              <Menu.Portal>
                <Menu.Positioner
                  side="left"
                  align="end"
                  sideOffset={6}
                  collisionPadding={8}
                  collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "start" }}
                  className="z-50 outline-hidden"
                >
                  <Menu.Popup className="max-h-[min(20rem,var(--available-height))] w-72 max-w-[var(--available-width)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-md outline-hidden">
                    <Menu.RadioGroup
                      aria-label={modelMenuLabel}
                      value={JSON.stringify([modelSelection?.providerId, modelSelection?.modelId])}
                    >
                      {[...modelGroups.values()].map(({ provider, models }) => (
                        <Menu.Group
                          key={provider.id}
                          className="border-t border-border py-1 first:border-t-0 first:pt-0 last:pb-0"
                        >
                          <Menu.GroupLabel
                            className="truncate px-2.5 py-1.5 text-xs font-medium text-muted-foreground"
                            title={provider.name}
                          >
                            {provider.name}
                          </Menu.GroupLabel>
                          {models.map((model) => (
                            <Menu.RadioItem
                              key={model.id}
                              value={JSON.stringify([provider.id, model.id])}
                              label={formatModelLabel(model, models)}
                              closeOnClick
                              disabled={disabled}
                              onClick={() =>
                                onModelChange({ providerId: provider.id, modelId: model.id })
                              }
                              className="flex cursor-default items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-sm outline-hidden select-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                            >
                              <span
                                className="min-w-0 truncate"
                                title={formatModelLabel(model, models)}
                              >
                                {formatModelLabel(model, models)}
                              </span>
                              <Menu.RadioItemIndicator className="flex shrink-0 items-center">
                                <Check className="size-4" />
                              </Menu.RadioItemIndicator>
                            </Menu.RadioItem>
                          ))}
                        </Menu.Group>
                      ))}
                    </Menu.RadioGroup>
                    {availableModels.length === 0 ? (
                      <div className="px-2.5 py-2 text-sm text-muted-foreground">暂无可用模型</div>
                    ) : null}
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.SubmenuRoot>
            {thinkingLevels.length > 0 ? (
              <Menu.SubmenuRoot>
                <Menu.SubmenuTrigger
                  label="推理强度"
                  openOnHover
                  className="flex cursor-default items-center gap-3 rounded-lg px-3 py-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-popup-open:bg-accent data-popup-open:text-accent-foreground"
                >
                  <span className="shrink-0 font-medium">推理强度</span>
                  <span className="ml-auto text-muted-foreground">{thinkingLabel}</span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </Menu.SubmenuTrigger>
                <Menu.Portal>
                  <Menu.Positioner
                    side="left"
                    align="end"
                    sideOffset={6}
                    collisionPadding={8}
                    collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "start" }}
                    className="z-50 outline-hidden"
                  >
                    <Menu.Popup className="max-h-[var(--available-height)] w-36 max-w-[var(--available-width)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-md outline-hidden">
                      <Menu.RadioGroup aria-label="推理强度" value={thinkingLevel ?? ""}>
                        {thinkingLevels.map((level) => (
                          <Menu.RadioItem
                            key={level}
                            value={level}
                            label={THINKING_LEVEL_LABELS[level]}
                            closeOnClick
                            disabled={disabled}
                            onClick={() => onThinkingChange(level)}
                            className="flex cursor-default items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-sm outline-hidden select-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                          >
                            <span>{THINKING_LEVEL_LABELS[level]}</span>
                            <Menu.RadioItemIndicator className="flex shrink-0 items-center">
                              <Check className="size-4" />
                            </Menu.RadioItemIndicator>
                          </Menu.RadioItem>
                        ))}
                      </Menu.RadioGroup>
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.SubmenuRoot>
            ) : null}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

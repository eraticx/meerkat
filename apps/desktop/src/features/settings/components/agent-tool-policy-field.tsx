import {
  Blocks,
  FilePenLine,
  FileSearch,
  Files,
  FolderOpen,
  Globe,
  ListTodo,
  PlugZap,
  Search,
  ShieldAlert,
  TerminalSquare,
  type LucideIcon,
} from "lucide-react";

import {
  agentToolCapabilities,
  agentToolCapabilitiesAlwaysAvailable,
  type AgentToolCapability,
  type AgentToolPolicy,
} from "@meerkat/protocol";
import { t, useLocaleStore } from "@/lib/i18n";

interface ToolCapabilityOption {
  readonly value: AgentToolCapability;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly hasSideEffects?: boolean;
}

const toolCapabilityOptions: readonly ToolCapabilityOption[] = [
  { value: "filesystem.read", label: "读取文件", icon: Files },
  { value: "filesystem.ls", label: "列出目录", icon: FolderOpen },
  { value: "filesystem.find", label: "查找文件", icon: FileSearch },
  { value: "filesystem.grep", label: "搜索文本", icon: Search },
  {
    value: "filesystem.modify",
    label: "修改文件",
    icon: FilePenLine,
    hasSideEffects: true,
  },
  {
    value: "command.execute",
    label: "执行命令",
    icon: TerminalSquare,
    hasSideEffects: true,
  },
  { value: "web.fetch", label: "读取网页", icon: Globe },
  { value: "web.search", label: "搜索网络", icon: Search },
  { value: "task.write", label: "管理任务", icon: ListTodo },
  { value: "extension.discover", label: "发现扩展", icon: Blocks },
  {
    value: "extension.execute",
    label: "执行扩展",
    icon: PlugZap,
    hasSideEffects: true,
  },
];

const configurableToolCapabilities = agentToolCapabilities.filter(
  (capability) =>
    !agentToolCapabilitiesAlwaysAvailable.some((candidate) => candidate === capability),
);

interface AgentToolPolicyFieldProps {
  readonly value: AgentToolPolicy;
  readonly disabled: boolean;
  readonly onChange: (value: AgentToolPolicy) => void;
}

/** Renders the stable tool capabilities made visible to one configured Agent. */
export function AgentToolPolicyField({ value, disabled, onChange }: AgentToolPolicyFieldProps) {
  useLocaleStore((state) => state.locale);
  const allowed = new Set(value.mode === "custom" ? value.allowed : configurableToolCapabilities);

  const setMode = (mode: AgentToolPolicy["mode"]): void => {
    onChange(
      mode === "all"
        ? { mode: "all" }
        : value.mode === "custom"
          ? value
          : { mode: "custom", allowed: [...configurableToolCapabilities] },
    );
  };

  const toggleCapability = (capability: AgentToolCapability, enabled: boolean): void => {
    const next = new Set(allowed);
    if (enabled) next.add(capability);
    else next.delete(capability);
    onChange({
      mode: "custom",
      allowed: configurableToolCapabilities.filter((candidate) => next.has(candidate)),
    });
  };

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <div className="flex items-center justify-between gap-4">
        <legend className="text-sm">{t("可用工具")}</legend>
        <select
          value={value.mode}
          onChange={(event) => setMode(event.target.value === "custom" ? "custom" : "all")}
          className="h-9 rounded-md border bg-background px-3 text-sm outline-none focus-visible:border-ring"
          aria-label={t("智能体可用工具范围")}
        >
          <option value="all">{t("全部可用工具")}</option>
          <option value="custom">{t("自定义可用工具")}</option>
        </select>
      </div>
      {value.mode === "custom" ? (
        <div className="grid grid-cols-3 gap-x-4 gap-y-2 border-y py-3">
          {toolCapabilityOptions.map((option) => {
            const Icon = option.icon;
            return (
              <label
                key={option.value}
                className="flex h-9 min-w-0 items-center gap-2 rounded-sm px-2 text-sm hover:bg-muted/60"
              >
                <input
                  type="checkbox"
                  checked={allowed.has(option.value)}
                  onChange={(event) => toggleCapability(option.value, event.target.checked)}
                  className="size-4 shrink-0 accent-primary"
                />
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate">{t(option.label)}</span>
                {option.hasSideEffects ? (
                  <ShieldAlert
                    className="ml-auto size-3.5 shrink-0 text-destructive"
                    aria-label={t("可能产生外部影响")}
                  />
                ) : null}
              </label>
            );
          })}
        </div>
      ) : null}
    </fieldset>
  );
}

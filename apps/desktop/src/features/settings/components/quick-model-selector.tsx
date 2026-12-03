import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, Search } from "lucide-react";
import { useState } from "react";

import type { ModelProvider, ModelReference } from "@meerkat/protocol";

import { formatModelLabel } from "@/lib/model-endpoints";
import { t, useLocaleStore } from "@/lib/i18n";

interface QuickModelOption {
  readonly value: string;
  readonly label: string;
  readonly search: string;
  readonly reference: ModelReference | null;
}

interface QuickModelGroup {
  readonly id: string;
  readonly label: string;
  readonly items: QuickModelOption[];
}

/** Searchable, provider-grouped chat model picker; automatic remains available for every query. */
export function QuickModelSelector({
  providers,
  selection,
  disabled,
  onChange,
}: {
  readonly providers: readonly ModelProvider[];
  readonly selection: ModelReference | null;
  readonly disabled: boolean;
  readonly onChange: (selection: ModelReference | null) => void;
}) {
  useLocaleStore((state) => state.locale);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const automatic: QuickModelOption = {
    value: "automatic",
    label: t("自动"),
    search: "",
    reference: null,
  };
  const groups: QuickModelGroup[] = [
    { id: "automatic", label: "", items: [automatic] },
    ...providers
      .filter((provider) => provider.enabled && provider.type === "chat")
      .map((provider) => ({
        id: provider.id,
        label: provider.name,
        items: provider.models
          .filter((model) => model.enabled && model.type === "chat")
          .map((model) => ({
            value: `${provider.id}:${model.id}`,
            label: `${formatModelLabel(model, provider.models)} · ${provider.name}`,
            search: `${model.label} ${model.modelId} ${provider.name}`.toLowerCase(),
            reference: { providerId: provider.id, modelId: model.id },
          })),
      }))
      .filter((group) => group.items.length > 0),
  ];
  const provider = providers.find(({ id }) => id === selection?.providerId);
  const model = provider?.models.find(({ id }) => id === selection?.modelId);
  const selected = selection
    ? {
        value: `${selection.providerId}:${selection.modelId}`,
        label:
          model && provider
            ? `${formatModelLabel(model, provider.models)} · ${provider.name}`
            : t("所选模型已不可用"),
        search: "",
        reference: selection,
      }
    : automatic;

  return (
    <Combobox.Root<QuickModelOption>
      items={groups}
      value={selected}
      disabled={disabled}
      open={open && !disabled}
      inputValue={query}
      onInputValueChange={setQuery}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        setQuery("");
      }}
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(item, value) => item.value === value.value}
      filter={(item, search) =>
        item.reference === null || item.search.includes(search.trim().toLowerCase())
      }
      onValueChange={(item) => {
        if (!item) return;
        setOpen(false);
        setQuery("");
        onChange(item.reference);
      }}
    >
      <Combobox.Trigger
        type="button"
        aria-label={t("选择快速模型")}
        className="flex h-11 w-full min-w-0 items-center justify-between gap-3 rounded-lg border bg-background px-3 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:opacity-50"
      >
        <span className="truncate">{selected.label}</span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={6} align="start" className="z-50">
          <Combobox.Popup className="w-[var(--anchor-width)] min-w-64 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg outline-none">
            <div className="relative border-b p-2">
              <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
              <Combobox.Input
                aria-label={t("搜索模型或提供商")}
                placeholder={t("搜索模型或提供商")}
                className="h-9 w-full rounded-md bg-muted/40 pr-3 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
              />
            </div>
            <Combobox.List className="max-h-72 overflow-y-auto p-1">
              {(group: QuickModelGroup) => (
                <Combobox.Group key={group.id} items={group.items}>
                  {group.label ? (
                    <Combobox.GroupLabel className="px-2 py-1.5 text-xs text-muted-foreground">
                      {group.label}
                    </Combobox.GroupLabel>
                  ) : null}
                  <Combobox.Collection>
                    {(item: QuickModelOption) => (
                      <Combobox.Item
                        key={item.value}
                        value={item}
                        className="flex cursor-default items-center gap-2 rounded-md px-2 py-2 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                      >
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        <Combobox.ItemIndicator>
                          <Check className="size-4 shrink-0" />
                        </Combobox.ItemIndicator>
                      </Combobox.Item>
                    )}
                  </Combobox.Collection>
                </Combobox.Group>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

import { FolderOpen, LoaderCircle, Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";

/**
 * Editable primary-first directory list; removing a row only changes the project selection.
 * `autoFocus` defaults to true; disable it when another form field should receive initial focus.
 */
export function ProjectDirectoryPicker({
  paths,
  input,
  disabled,
  browsing,
  autoFocus = true,
  onInputChange,
  onChange,
  onBrowse,
}: {
  readonly paths: readonly string[];
  readonly input: string;
  readonly disabled: boolean;
  readonly browsing: boolean;
  readonly autoFocus?: boolean;
  readonly onInputChange: (input: string) => void;
  readonly onChange: (paths: string[]) => void;
  readonly onBrowse: () => void;
}) {
  const { t } = useTranslation();
  const addInput = () => {
    const path = input.trim();
    if (!path || disabled || paths.length >= 20) return;
    if (!paths.includes(path)) onChange([...paths, path]);
    onInputChange("");
  };

  return (
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="mb-2 text-sm font-medium">
        {t("项目目录")} <span className="text-destructive">*</span>
      </legend>
      {paths.map((path, index) => {
        const name =
          path
            .replace(/[\\/]+$/, "")
            .split(/[\\/]/)
            .pop() || path;
        return (
          <div
            key={path}
            className="flex min-h-11 items-center gap-2 rounded-lg bg-muted/60 px-3 py-2"
          >
            <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span title={path} className="min-w-0 truncate text-sm">
              {name}
            </span>
            {index === 0 ? (
              <span className="shrink-0 rounded-full border border-primary px-1.5 py-0.5 text-xs text-primary">
                {t("主要")}
              </span>
            ) : (
              <button
                type="button"
                className="ml-auto shrink-0 rounded px-1 text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                aria-label={t("将 {name} 设为主要目录", { name })}
                onClick={() => onChange([path, ...paths.filter((item) => item !== path)])}
              >
                {t("设为主要")}
              </button>
            )}
            <button
              type="button"
              title={t("移除目录绑定，保留本地文件")}
              aria-label={t("移除目录 {name}", { name })}
              className={`flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 ${index === 0 ? "ml-auto" : ""}`}
              onClick={() => onChange(paths.filter((item) => item !== path))}
            >
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
      <div className="flex gap-2">
        <input
          autoFocus={autoFocus}
          value={input}
          onChange={(event) => onInputChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && input.trim()) {
              event.preventDefault();
              addInput();
            }
          }}
          aria-label={t("项目目录路径")}
          placeholder={t("输入目录路径")}
          className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 font-mono text-xs outline-none focus-visible:border-ring disabled:opacity-60"
        />
        {input.trim() ? (
          <Button
            type="button"
            variant="outline"
            className="h-10"
            onClick={addInput}
            disabled={disabled || paths.length >= 20}
          >
            <Plus />
            {t("添加")}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          className="h-10"
          disabled={disabled || paths.length >= 20}
          onClick={onBrowse}
        >
          {browsing ? <LoaderCircle className="animate-spin" /> : <Plus />}
          {t("添加目录")}
        </Button>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {t("最多添加 20 个已有目录。命令默认在主要目录执行，AI 可访问所有绑定目录。")}
      </p>
    </fieldset>
  );
}

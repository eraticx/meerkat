import { useState, type FormEvent } from "react";
import { Eye, EyeOff, LoaderCircle, Plus, Trash2 } from "lucide-react";

import type { McpServerConfiguration, McpServerDetail } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";

const fieldClassName =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-60";

type McpTransport = McpServerConfiguration["transport"];

interface ValueRow {
  readonly id: string;
  readonly value: string;
}

interface KeyValueRow extends ValueRow {
  readonly name: string;
}

interface McpServerFormProps {
  readonly server: McpServerDetail | null;
  readonly isSaving: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (values: McpServerConfiguration) => void;
}

/**
 * Renders a transport-aware MCP server configuration form.
 *
 * @param props - Existing server details, save state and form callbacks.
 * @returns A form for STDIO process values or Streamable HTTP endpoint values.
 */
export function McpServerForm({ server, isSaving, onCancel, onSubmit }: McpServerFormProps) {
  useLocaleStore((state) => state.locale);
  const [transport, setTransport] = useState<McpTransport>(server?.transport ?? "stdio");
  const [command, setCommand] = useState(server?.transport === "stdio" ? server.command : "");
  const [args, setArgs] = useState<ValueRow[]>(() =>
    server?.transport === "stdio"
      ? server.args.map((value) => ({ id: crypto.randomUUID().replaceAll("-", ""), value }))
      : [],
  );
  const [environment, setEnvironment] = useState<KeyValueRow[]>(() =>
    server?.transport === "stdio" ? toRows(server.env) : [],
  );
  const [url, setUrl] = useState(server?.transport === "streamable-http" ? server.url : "");
  const [headers, setHeaders] = useState<KeyValueRow[]>(() =>
    server?.transport === "streamable-http" ? toRows(server.headers) : [],
  );
  const [error, setError] = useState<string | null>(null);

  const submitForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;
    const formData = new FormData(event.currentTarget);
    const common = {
      name: String(formData.get("name") ?? "").trim(),
      enabled: formData.get("enabled") === "on",
    };

    if (transport === "stdio") {
      const env = toRecord(environment, false);
      if (!env) {
        setError(t("环境变量名称不能重复。"));
        return;
      }
      setError(null);
      onSubmit({
        ...common,
        transport,
        command: command.trim(),
        args: args.map(({ value }) => value),
        env,
      });
      return;
    }

    if (!isValidStreamableHttpUrl(url)) {
      setError(t("请输入不包含用户名或密码的 HTTP(S) URL。"));
      return;
    }
    const requestHeaders = toRecord(headers, true);
    if (!requestHeaders) {
      setError(t("HTTP Header 名称不能重复（忽略大小写）。"));
      return;
    }
    setError(null);
    onSubmit({
      ...common,
      transport,
      url: url.trim(),
      headers: requestHeaders,
    });
  };

  return (
    <form className="mt-4" onSubmit={submitForm}>
      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-4">
          <label className="grid gap-1.5 text-sm">
            <span>{t("服务名称")}</span>
            <input
              name="name"
              required
              maxLength={100}
              disabled={isSaving}
              autoFocus
              autoComplete="off"
              defaultValue={server?.name ?? ""}
              placeholder="Filesystem"
              className={fieldClassName}
            />
          </label>

          <label className="grid gap-1.5 text-sm">
            <span>{t("传输方式")}</span>
            <select
              value={transport}
              disabled={isSaving}
              className={fieldClassName}
              onChange={(event) => setTransport(event.target.value as McpTransport)}
            >
              <option value="stdio">STDIO</option>
              <option value="streamable-http">Streamable HTTP</option>
            </select>
          </label>
        </div>

        {transport === "stdio" ? (
          <>
            <label className="grid gap-1.5 text-sm">
              <span>{t("启动命令")}</span>
              <input
                required
                maxLength={2048}
                disabled={isSaving}
                autoComplete="off"
                spellCheck={false}
                value={command}
                placeholder="npx"
                className={`${fieldClassName} font-mono`}
                onChange={(event) => setCommand(event.target.value)}
              />
            </label>

            <ArgumentFields args={args} isSaving={isSaving} onChange={setArgs} />

            <SecretKeyValueFields
              title="环境变量"
              addLabel="添加变量"
              nameLabel="环境变量名称"
              namePattern="[A-Za-z_][A-Za-z0-9_]*"
              namePlaceholder="API_TOKEN"
              rows={environment}
              isSaving={isSaving}
              onChange={setEnvironment}
            />
          </>
        ) : (
          <>
            <label className="grid gap-1.5 text-sm">
              <span>{t("服务 URL")}</span>
              <input
                type="url"
                required
                maxLength={2048}
                disabled={isSaving}
                autoComplete="url"
                spellCheck={false}
                value={url}
                placeholder="https://mcp.example.com/mcp"
                className={`${fieldClassName} font-mono`}
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>

            <SecretKeyValueFields
              title="HTTP Headers"
              addLabel="添加 Header"
              nameLabel="HTTP Header 名称"
              namePattern="[!#$%&'*+.^_`|~0-9A-Za-z-]+"
              namePlaceholder="Authorization"
              rows={headers}
              isSaving={isSaving}
              onChange={setHeaders}
            />
          </>
        )}

        <label className="flex items-center gap-2 text-sm">
          <input
            name="enabled"
            type="checkbox"
            disabled={isSaving}
            defaultChecked={server?.enabled ?? true}
            className="size-4"
          />
          <span>{t("启用服务")}</span>
        </label>
      </div>

      {error ? <p className="mt-3 text-sm text-destructive">{error}</p> : null}

      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={isSaving} onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button type="submit" disabled={isSaving}>
          {isSaving ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : null}
          {t("保存服务")}
        </Button>
      </div>
    </form>
  );
}

function ArgumentFields({
  args,
  isSaving,
  onChange,
}: {
  readonly args: readonly ValueRow[];
  readonly isSaving: boolean;
  readonly onChange: (rows: ValueRow[]) => void;
}) {
  useLocaleStore((state) => state.locale);
  return (
    <div className="grid gap-2">
      <div className="flex h-8 items-center justify-between">
        <span className="text-sm">{t("启动参数")}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isSaving || args.length >= 200}
          onClick={() =>
            onChange([...args, { id: crypto.randomUUID().replaceAll("-", ""), value: "" }])
          }
        >
          <Plus data-icon="inline-start" />
          {t("添加参数")}
        </Button>
      </div>
      {args.map((argument, index) => (
        <div key={argument.id} className="flex items-center gap-2">
          <input
            required
            maxLength={8192}
            disabled={isSaving}
            autoComplete="off"
            spellCheck={false}
            value={argument.value}
            aria-label={t("启动参数 {index}", { index: index + 1 })}
            placeholder="--yes"
            className={`${fieldClassName} font-mono`}
            onChange={(event) =>
              onChange(
                args.map((candidate) =>
                  candidate.id === argument.id
                    ? { ...candidate, value: event.target.value }
                    : candidate,
                ),
              )
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={isSaving}
            aria-label={t("移除启动参数 {index}", { index: index + 1 })}
            title={t("移除参数")}
            onClick={() => onChange(args.filter(({ id }) => id !== argument.id))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
    </div>
  );
}

function SecretKeyValueFields({
  title,
  addLabel,
  nameLabel,
  namePattern,
  namePlaceholder,
  rows,
  isSaving,
  onChange,
}: {
  readonly title: string;
  readonly addLabel: string;
  readonly nameLabel: string;
  readonly namePattern: string;
  readonly namePlaceholder: string;
  readonly rows: readonly KeyValueRow[];
  readonly isSaving: boolean;
  readonly onChange: (rows: KeyValueRow[]) => void;
}) {
  useLocaleStore((state) => state.locale);
  const [showsValues, setShowsValues] = useState(false);
  return (
    <div className="grid gap-2">
      <div className="flex h-8 items-center justify-between">
        <span className="text-sm">{t(title)}</span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={isSaving || rows.length === 0}
            aria-label={t(showsValues ? "隐藏{title}值" : "显示{title}值", { title: t(title) })}
            title={t(showsValues ? "隐藏{title}值" : "显示{title}值", { title: t(title) })}
            onClick={() => setShowsValues((current) => !current)}
          >
            {showsValues ? <EyeOff /> : <Eye />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isSaving || rows.length >= 100}
            onClick={() =>
              onChange([
                ...rows,
                { id: crypto.randomUUID().replaceAll("-", ""), name: "", value: "" },
              ])
            }
          >
            <Plus data-icon="inline-start" />
            {t(addLabel)}
          </Button>
        </div>
      </div>
      {rows.map((row, index) => (
        <div
          key={row.id}
          className="grid grid-cols-[minmax(10rem,0.8fr)_minmax(12rem,1.2fr)_2rem] items-center gap-2"
        >
          <input
            required
            pattern={namePattern}
            maxLength={200}
            disabled={isSaving}
            autoComplete="off"
            spellCheck={false}
            value={row.name}
            aria-label={t("字段 {title} {index}", { title: t(nameLabel), index: index + 1 })}
            placeholder={namePlaceholder}
            className={`${fieldClassName} font-mono`}
            onChange={(event) =>
              onChange(
                rows.map((candidate) =>
                  candidate.id === row.id ? { ...candidate, name: event.target.value } : candidate,
                ),
              )
            }
          />
          <input
            type={showsValues ? "text" : "password"}
            maxLength={10000}
            disabled={isSaving}
            autoComplete="new-password"
            spellCheck={false}
            value={row.value}
            aria-label={t("{title}值 {index}", { title: t(title), index: index + 1 })}
            className={`${fieldClassName} font-mono`}
            onChange={(event) =>
              onChange(
                rows.map((candidate) =>
                  candidate.id === row.id ? { ...candidate, value: event.target.value } : candidate,
                ),
              )
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={isSaving}
            aria-label={t("移除{title} {index}", { title: t(title), index: index + 1 })}
            title={t("移除{title}", { title: t(title) })}
            onClick={() => onChange(rows.filter(({ id }) => id !== row.id))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
    </div>
  );
}

function toRows(values: Readonly<Record<string, string>>): KeyValueRow[] {
  return Object.entries(values).map(([name, value]) => ({
    id: crypto.randomUUID().replaceAll("-", ""),
    name,
    value,
  }));
}

function toRecord(rows: readonly KeyValueRow[], caseInsensitiveNames: boolean) {
  const values: Record<string, string> = {};
  const names = new Set<string>();
  for (const row of rows) {
    const name = row.name.trim();
    const comparableName = caseInsensitiveNames ? name.toLowerCase() : name;
    if (names.has(comparableName)) return null;
    names.add(comparableName);
    values[name] = row.value;
  }
  return values;
}

function isValidStreamableHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

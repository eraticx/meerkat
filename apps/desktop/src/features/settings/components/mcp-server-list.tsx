import { AlertCircle, LoaderCircle, Pencil, PlugZap, Plus, Trash2 } from "lucide-react";

import type { McpOAuthMode, McpOAuthStatus, McpServer } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";

interface McpServerListProps {
  readonly servers: readonly McpServer[];
  readonly isLoading: boolean;
  readonly isSaving: boolean;
  readonly loadingServerId: string | null;
  readonly testingServerId: string | null;
  readonly testResult: { readonly serverId: string; readonly toolCount: number } | null;
  readonly oauthProgress: {
    readonly serverId: string;
    readonly state: "starting" | "waiting" | "saving";
  } | null;
  readonly onAuthorize: (server: McpServer, mode: McpOAuthMode) => void;
  readonly onCancelAuthorization: () => void;
  readonly onCreate: () => void;
  readonly onEdit: (server: McpServer) => void;
  readonly onTest: (server: McpServer) => void;
  readonly onDelete: (server: McpServer) => void;
}

/**
 * Renders configured MCP servers and their management actions.
 *
 * @param props - Server collection, loading states and CRUD callbacks.
 * @returns The MCP server settings list.
 */
export function McpServerList({
  servers,
  isLoading,
  isSaving,
  loadingServerId,
  testingServerId,
  testResult,
  oauthProgress,
  onAuthorize,
  onCancelAuthorization,
  onCreate,
  onEdit,
  onTest,
  onDelete,
}: McpServerListProps) {
  useLocaleStore((state) => state.locale);
  const busy =
    isSaving || loadingServerId !== null || testingServerId !== null || oauthProgress !== null;
  return (
    <section aria-label={t("MCP 服务")} className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
      <div className="mx-auto w-full max-w-4xl">
        <div className="flex h-14 items-center justify-between border-b">
          <h2 className="text-sm font-medium">{t("已配置服务")}</h2>
          <Button type="button" disabled={busy} onClick={onCreate}>
            <Plus data-icon="inline-start" />
            {t("新增服务")}
          </Button>
        </div>

        {isLoading ? (
          <div className="flex h-40 items-center justify-center text-muted-foreground">
            <LoaderCircle className="size-5 animate-spin" aria-label={t("正在加载 MCP 服务")} />
          </div>
        ) : servers.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm font-medium">{t("尚未配置 MCP 服务")}</p>
          </div>
        ) : (
          servers.map((server) => (
            <div
              key={server.id}
              className="flex min-w-0 items-center justify-between gap-6 border-b py-4"
            >
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-medium" data-locale-skip>
                  {server.name}
                </h3>
                <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                  <span data-locale-skip>
                    {server.transport === "stdio" ? server.command : server.url}
                  </span>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {server.transport === "stdio" ? (
                    <>
                      {t("STDIO · {status} · {arguments} 个参数 · {variables} 个环境变量", {
                        status: server.enabled ? t("已启用") : t("已禁用"),
                        arguments: server.argumentCount,
                        variables: server.environmentVariableCount,
                      })}
                    </>
                  ) : (
                    <>
                      {t("Streamable HTTP · {status} · {count} 个 Header", {
                        status: server.enabled ? t("已启用") : t("已禁用"),
                        count: server.headerCount,
                      })}
                    </>
                  )}
                  {testResult?.serverId === server.id ? (
                    <span className="text-muted-foreground">
                      {t(" · 最近测试 {count} 个工具", { count: testResult.toolCount })}
                    </span>
                  ) : null}
                  <span
                    className={connectionStateClass(server.connection.state)}
                    title={connectionStateTitle(server.connection)}
                  >
                    {` · ${connectionStateLabel(server.connection)}`}
                    {server.connection.toolCount !== null
                      ? t("，{count} 个工具", { count: server.connection.toolCount })
                      : null}
                  </span>
                </p>
                {server.connection.state === "failed" && server.connection.error ? (
                  <p
                    className="mt-1.5 flex items-start gap-1.5 text-xs leading-5 text-destructive select-text"
                    data-locale-skip
                  >
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1 break-words">{server.connection.error}</span>
                  </p>
                ) : null}
                {server.enabled && server.transport === "streamable-http" && server.oauth ? (
                  <McpOAuthActions
                    status={server.oauth}
                    progress={oauthProgress?.serverId === server.id ? oauthProgress.state : null}
                    disabled={busy}
                    authorize={(mode) => onAuthorize(server, mode)}
                    cancel={onCancelAuthorization}
                    retry={() => onTest(server)}
                  />
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  aria-label={`${t("测试 MCP 服务")} ${server.name}`}
                  title={t("测试连接")}
                  onClick={() => onTest(server)}
                >
                  {testingServerId === server.id ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <PlugZap />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  aria-label={`${t("编辑 MCP 服务")} ${server.name}`}
                  title={t("编辑 MCP 服务")}
                  onClick={() => onEdit(server)}
                >
                  {loadingServerId === server.id ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <Pencil />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-destructive hover:text-destructive"
                  disabled={busy}
                  aria-label={`${t("删除 MCP 服务")} ${server.name}`}
                  title={t("删除 MCP 服务")}
                  onClick={() => onDelete(server)}
                >
                  <Trash2 />
                </Button>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

/** Keeps authorization actions and persistence status separate from the connection diagnostic. */
function McpOAuthActions({
  status,
  progress,
  disabled,
  authorize,
  cancel,
  retry,
}: {
  readonly status: McpOAuthStatus;
  readonly progress: NonNullable<McpServerListProps["oauthProgress"]>["state"] | null;
  readonly disabled: boolean;
  readonly authorize: (mode: McpOAuthMode) => void;
  readonly cancel: () => void;
  readonly retry: () => void;
}) {
  if (progress) {
    const label =
      progress === "starting"
        ? t("正在准备 OAuth 授权")
        : progress === "saving"
          ? t("正在保存 OAuth 授权")
          : t("等待浏览器授权");
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5" role="status">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          {label}
        </span>
        {progress === "waiting" ? (
          <Button variant="outline" size="xs" onClick={cancel}>
            {t("取消授权")}
          </Button>
        ) : null}
      </div>
    );
  }
  switch (status.state) {
    case "idle":
      return null;
    case "required":
      return (
        <div className="mt-2">
          <Button
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => authorize("persistent")}
          >
            {status.reauthorize ? t("重新授权") : t("授权")}
          </Button>
        </div>
      );
    case "storage-unavailable":
      return (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{t("凭证库不可用，请恢复访问后重试。")}</span>
          <Button
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => (status.temporaryAllowed ? authorize("persistent") : retry())}
          >
            {t("重试")}
          </Button>
          {status.temporaryAllowed ? (
            <Button
              variant="outline"
              size="xs"
              disabled={disabled}
              onClick={() => authorize("temporary")}
            >
              {t("仅本次运行授权")}
            </Button>
          ) : null}
        </div>
      );
    case "unsupported":
      return (
        <p className="mt-2 text-xs text-muted-foreground">
          {t("此服务不支持 Meerkat 的动态客户端注册或 PKCE。")}
        </p>
      );
    case "authorized":
      return (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
          <span>
            {status.mode === "persistent" ? t("OAuth 已授权") : t("OAuth 已授权（仅本次运行）")}
          </span>
          {status.mode === "temporary" ? (
            <Button
              variant="outline"
              size="xs"
              disabled={disabled}
              onClick={() => authorize("persistent")}
            >
              {t("改为持久授权")}
            </Button>
          ) : null}
        </div>
      );
  }
}

function connectionStateLabel(connection: McpServer["connection"]): string {
  switch (connection.state) {
    case "connecting":
      return t("连接中");
    case "connected":
      return t("已连接");
    case "failed":
      return connection.httpStatus !== null
        ? t("连接失败（HTTP {status}）", { status: connection.httpStatus })
        : t("连接失败");
    default:
      return t("未连接");
  }
}

function connectionStateTitle(connection: McpServer["connection"]): string | undefined {
  if (connection.state !== "failed") return undefined;
  const parts: string[] = [];
  if (connection.httpStatus !== null) parts.push(`HTTP ${connection.httpStatus}`);
  if (connection.error) parts.push(connection.error);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function connectionStateClass(state: McpServer["connection"]["state"]): string {
  switch (state) {
    case "connected":
      return "text-emerald-700 dark:text-emerald-400";
    case "failed":
      return "text-destructive";
    case "connecting":
      return "text-amber-700 dark:text-amber-400";
    default:
      return "text-muted-foreground";
  }
}

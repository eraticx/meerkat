import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import type { McpServerService } from "./configure.js";
import { McpOAuthOperationError } from "./oauth-error.js";

/**
 * Routes login/logout to the app-owned OAuth path after takeover, and otherwise leaves Pi in charge.
 * @returns True when the command must not also run against Pi's legacy credential store.
 */
export async function handleManagedMcpCommand(
  service: McpServerService,
  registered: ReadonlyMap<string, unknown>,
  args: string,
  ctx: ExtensionCommandContext,
  legacy: (args: string, ctx: ExtensionCommandContext) => Promise<void>,
): Promise<boolean> {
  const [action, ...name] = args.trim().split(/\s+/u);
  if (action !== "login" && action !== "logout") return false;
  const managed = service.listServers().filter((summary) => {
    const server = service.getServer(summary.id);
    return server && service.oauth.isManaged(server);
  });
  if (managed.length === 0) return false;
  let target =
    name.length > 0
      ? managed.find((server) => server.id === name[0] || server.name === name.join(" "))
      : undefined;
  if (name.length > 0 && !target) return false;
  if (!target) {
    const legacyCandidates = service.listServers().filter((summary) => {
      if (!registered.has(summary.id) || managed.some((server) => server.id === summary.id))
        return false;
      const server = service.getServer(summary.id);
      return (
        server?.transport === "streamable-http" &&
        server.enabled &&
        !Object.keys(server.headers).some((header) => header.toLowerCase() === "authorization")
      );
    });
    const candidates = [...managed, ...legacyCandidates];
    if (candidates.length > 1) {
      const chosen = await ctx.ui.select(
        "选择 MCP 服务",
        candidates.map((server) => server.name),
      );
      if (chosen === undefined) return true;
      const legacyTarget = legacyCandidates.find((server) => server.name === chosen);
      if (legacyTarget) {
        await legacy(`${action} ${legacyTarget.id}`, ctx);
        return true;
      }
      target = managed.find((server) => server.name === chosen);
    } else target = managed[0];
  }
  if (!target) return true;
  if (action === "login") {
    ctx.ui.notify(
      "此 MCP 由 Meerkat 设置页管理。请前往「设置 → MCP 服务」，测试连接后完成授权。",
      "info",
    );
    return true;
  }
  try {
    await service.clearOAuth(target.id);
    ctx.ui.notify("已清除该 MCP 服务的本机 OAuth 授权。", "info");
  } catch (error) {
    ctx.ui.notify(
      error instanceof McpOAuthOperationError
        ? error.message
        : "无法清除该 MCP 服务的授权，请重试。",
      "error",
    );
  }
  return true;
}

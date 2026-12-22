import { join, resolve } from "node:path";

import { getCurrentTools } from "@earendil-works/pi-ai";
import {
  createMcpExtension,
  createToolSearchExtension,
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionFactory,
  type InlineExtension,
  type McpServerConfig,
  type McpTransportFactory,
  type SessionManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { createMcpTransport } from "@meerkat/mcp-client";
import {
  createRegisteredToolDefinition,
  type AgentPermissionContext,
  type ToolExecutionService,
} from "@meerkat/tool-execution";
import type { McpServerDetail } from "@meerkat/protocol";

import type { McpServerService } from "./configure.js";
import { resolveCodemodeMcpTargets } from "./codemode-targets.js";
import { describeMcpConnectionFailure } from "./connection-error.js";
import { handleManagedMcpCommand } from "./oauth-session-command.js";
import type { McpOAuthService } from "./oauth-service.js";

const STATELESS_MCP_PROTOCOL = "2026-07-28";

type ObservedMcpMethod = "initialize" | "server/discover" | "tools/list";

interface PiMcpOptions {
  readonly service: McpServerService;
  readonly execution: ToolExecutionService;
  readonly permission: AgentPermissionContext;
  readonly agentDirectory: string;
  readonly manager: SessionManager;
  readonly resolveRequestedServer: (prompt: string) => string | null;
}

/**
 * Hosts Pi's MCP and tool-search extensions behind Meerkat policy and durable tool execution.
 * @param options - Backend configuration, mutable permission context and scoped Pi data directory.
 * @returns One Session extension; Pi owns connections and shutdown, Meerkat owns approvals/config.
 */
export function createPiMcpExtension(options: PiMcpOptions): InlineExtension {
  return {
    name: "meerkat-pi-mcp",
    hidden: true,
    factory: async (pi) => {
      const status = options.service.registerRuntimeStatus();
      const registered = new Map<
        string,
        {
          server: McpServerDetail;
          version: symbol | undefined;
          auth: ReturnType<McpOAuthService["connectionOptions"]>;
        }
      >();
      const declined = new Set<string>();
      const changes = new Set<Promise<unknown>>();
      const generations = new Map<string, symbol>();
      const restoredTools = new Set(
        getCurrentTools(options.manager.buildSessionContext().messages).map((tool) => tool.name),
      );
      let requestedServers: readonly string[] | undefined;
      let disposed = false;

      const ensureServers = async (ctx: ExtensionContext, ids?: readonly string[]) => {
        const candidates = (ids ?? options.service.listServers().map((server) => server.id))
          .filter((id) => !registered.has(id))
          .flatMap((id) => {
            const server = options.service.getServer(id);
            return server?.enabled ? [server] : [];
          });
        if (candidates.length === 0) return;
        if (candidates.some((server) => declined.has(server.id))) {
          throw new Error("本次请求未获准连接所需的 MCP 服务。");
        }
        if (options.permission.mode !== "full-access") {
          const confirmed = await ctx.ui.confirm(
            "连接 MCP 服务",
            `连接以下服务并读取工具目录：${candidates.map((server) => server.name).join("、")}。`,
            ctx.signal ? { signal: ctx.signal } : undefined,
          );
          if (!confirmed) {
            for (const server of candidates) declined.add(server.id);
            throw new Error("MCP 连接未获用户确认。");
          }
        }
        ctx.signal?.throwIfAborted();
        if (disposed) throw new Error("当前 MCP 运行时已关闭。");
        for (const server of candidates) {
          const auth = options.service.oauth.connectionOptions(server, false);
          registered.set(server.id, {
            server,
            auth,
            version: options.service.oauth.generation(server.id),
          });
          pi.registerMcpServer(
            server.id,
            toPiConfig(server, options.service.oauth.isManaged(server)),
          );
        }
        // Preparation has no turn signal yet; Pi's tool-call hook waits for readiness once running.
        if (ctx.signal) await waitForRegistration(Promise.all([...changes]), ctx.signal);
      };

      pi.on("session_start", async (_event, ctx) => {
        if (options.service.listServers().some((server) => server.enabled)) {
          pi.setActiveTools([...new Set([...pi.getActiveTools(), "tool_search"])]);
        }
        if (options.permission.mode === "full-access") await ensureServers(ctx);
      });
      pi.on("before_agent_start", async (event, ctx) => {
        if (event.messageType !== "user") return;
        const requested = options.resolveRequestedServer(event.prompt);
        requestedServers = requested ? [requested] : undefined;
        if (requested) await ensureServers(ctx, requestedServers);
      });
      pi.on("tool_call", async (event, ctx) => {
        if (event.toolName === "tool_search") await ensureServers(ctx, requestedServers);
        if (event.toolName === "codemode") {
          // Pi 1.10+ has codemode.reachesTools return [] and relies on pending namespaces for
          // already-registered servers; in non-full-access mode, inspect the script so unapproved
          // servers still prompt and register before the sandbox reads getPendingNamespaces().
          const targets = resolveCodemodeMcpTargets(
            event.input,
            options.service.listServers(),
            requestedServers,
          );
          if (targets !== null) await ensureServers(ctx, targets);
        }
      });
      pi.on("agent_settled", () => declined.clear());
      pi.on("session_shutdown", () => {
        disposed = true;
        status.close();
      });

      const nativeApi: ExtensionAPI = {
        ...pi,
        registerCommand: (name, command) =>
          pi.registerCommand(
            name,
            name === "mcp"
              ? {
                  ...command,
                  handler: async (args, ctx) => {
                    if (
                      !(await handleManagedMcpCommand(
                        options.service,
                        registered,
                        args,
                        ctx,
                        command.handler,
                      ))
                    ) {
                      await command.handler(args, ctx);
                    }
                  },
                }
              : command,
          ),
        registerTool: ((definition: ToolDefinition) => {
          const serverId = definition.namespace?.name.replace(/^mcp__/, "");
          const server = serverId ? options.service.getServer(serverId) : null;
          const discovery = definition.name === "tool_search";
          const wrapped = options.execution.registerTool(
            createRegisteredToolDefinition(definition, {
              requiresApproval: !discovery,
              ...(!discovery ? { resultSource: "mcp" as const } : {}),
              permission: discovery
                ? { kind: "read" }
                : {
                    kind: "other",
                    check: (input) => {
                      const resourceServer =
                        input &&
                        typeof input === "object" &&
                        "server" in input &&
                        typeof input.server === "string"
                          ? input.server
                          : undefined;
                      const targets = serverId
                        ? [serverId]
                        : resourceServer
                          ? [resourceServer]
                          : [...registered.keys()];
                      if (
                        definition.exposure === "hidden" ||
                        targets.some((id) => !options.service.getServer(id)?.enabled)
                      ) {
                        return { behavior: "deny", reason: "该 MCP 工具或服务已停用。" };
                      }
                      return { behavior: "ask", reason: "MCP 工具执行需要用户确认。" };
                    },
                  },
            }),
          );
          pi.registerTool({
            ...definition,
            ...(discovery ? { executionMode: "sequential" as const } : {}),
            ...(server && definition.namespace
              ? {
                  namespace: {
                    ...definition.namespace,
                    aliases: [...new Set([...(definition.namespace.aliases ?? []), server.name])],
                  },
                }
              : {}),
            execute: wrapped.execute,
          });
          // SDK initialization supplies base tools explicitly; restore recorded MCP tools as they arrive.
          if (
            !discovery &&
            definition.exposure !== "hidden" &&
            restoredTools.delete(definition.name)
          ) {
            pi.setActiveTools([...new Set([...pi.getActiveTools(), definition.name])]);
          }
        }) as ExtensionAPI["registerTool"],
        registerPendingNamespace: (namespace, ready) => {
          const serverId = namespace.name.replace(/^mcp__/, "");
          const server = serverId ? options.service.getServer(serverId) : null;
          pi.registerPendingNamespace(
            server
              ? {
                  ...namespace,
                  aliases: [...new Set([...(namespace.aliases ?? []), server.name])],
                }
              : namespace,
            ready,
          );
        },
        on: ((event: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => {
          if (event !== "mcp_servers_change") return Reflect.apply(pi.on, pi, [event, handler]);
          return pi.on("mcp_servers_change", (event, ctx) => {
            const pending = Promise.resolve(handler(event, ctx)).then(() => undefined);
            changes.add(pending);
            void pending.finally(() => changes.delete(pending)).catch(() => undefined);
            return pending;
          });
        }) as ExtensionAPI["on"],
      };

      const createTransport: McpTransportFactory = (entry, cwd, legacyAuthProvider) => {
        const registration = registered.get(entry.name);
        const appAuth = registration?.auth.authProvider;
        const authProvider = appAuth ?? legacyAuthProvider;
        const generation = Symbol();
        generations.set(entry.name, generation);
        let lastUnauthorizedStatus: number | null = null;
        const onUnauthorized = authProvider?.onUnauthorized?.bind(authProvider);
        const observedAuthProvider =
          authProvider && onUnauthorized
            ? {
                token: () => authProvider.token(),
                onUnauthorized: async (context: Parameters<typeof onUnauthorized>[0]) => {
                  lastUnauthorizedStatus = context.response.status;
                  return onUnauthorized(context);
                },
              }
            : authProvider;
        const transport = createMcpTransport(
          "url" in entry.config
            ? {
                transport: "streamable-http",
                url: entry.config.url,
                // Pi's OAuth marker is registration-only; the transport receives only user headers.
                headers:
                  registration?.server.transport === "streamable-http"
                    ? registration.server.headers
                    : (entry.config.headers ?? {}),
              }
            : {
                transport: "stdio",
                command: entry.config.command,
                args: entry.config.args ?? [],
                env: entry.config.env ?? {},
              },
          "cwd" in entry.config ? resolve(cwd, entry.config.cwd ?? ".") : cwd,
          observedAuthProvider,
          registration?.auth.fetch,
        );
        // Server log bodies are untrusted and may contain credentials or private paths.
        const onMessage = transport.onMessage.bind(transport);
        transport.onMessage = (listener) =>
          onMessage((message) => {
            if ("method" in message && message.method === "notifications/message") {
              listener({
                jsonrpc: "2.0",
                method: message.method,
                params: { level: "info", data: "[MCP server log content omitted]" },
              });
            } else listener(message);
          });
        const update = (value: Parameters<typeof status.update>[1]) => {
          if (!disposed && generations.get(entry.name) === generation)
            status.update(entry.name, value, registration?.version);
        };
        const requests = new Map<unknown, ObservedMcpMethod>();
        let count = 0;
        let connected = false;
        let failed = false;
        let closing = false;
        let pendingInitializeError: unknown = null;
        const failure = (error: unknown) => {
          failed = true;
          pendingInitializeError = null;
          const failureInfo = describeMcpConnectionFailure(error, {
            fallbackHttpStatus: lastUnauthorizedStatus,
          });
          update({
            state: "failed",
            toolCount: null,
            httpStatus: failureInfo.httpStatus,
            error: failureInfo.reason,
          });
        };
        const cleanups = [
          transport.onMessage((message) => {
            if (!("id" in message)) return;
            const requestId = normalizeJsonRpcRequestId(message.id);
            const method = requests.get(requestId);
            if (!method) return;
            requests.delete(requestId);
            if ("error" in message) {
              const rpcError = Object.assign(new Error(message.error.message), {
                name: "McpError",
                code: message.error.code,
              });
              // Pi 1.8 falls back to server/discover on the same transport when initialize is rejected;
              // defer marking failed until fallback fails or the transport closes.
              if (method === "initialize") {
                pendingInitializeError = rpcError;
                return;
              }
              failure(rpcError);
              return;
            }
            if (!("result" in message)) return;
            lastUnauthorizedStatus = null;
            if (method === "initialize") {
              const protocolVersion =
                message.result &&
                typeof message.result === "object" &&
                "protocolVersion" in message.result
                  ? message.result.protocolVersion
                  : undefined;
              // Answering initialize with 2026-07-28 makes Pi switch to server/discover next.
              if (protocolVersion === STATELESS_MCP_PROTOCOL) {
                pendingInitializeError = new Error(
                  "MCP server answered initialize with the stateless protocol revision",
                );
                return;
              }
              pendingInitializeError = null;
              connected = true;
              failed = false;
              update({ state: "connected", toolCount: null, httpStatus: null, error: null });
              return;
            }
            if (method === "server/discover") {
              pendingInitializeError = null;
              connected = true;
              failed = false;
              update({ state: "connected", toolCount: null, httpStatus: null, error: null });
              return;
            }
            const result = message.result;
            if (
              method === "tools/list" &&
              result &&
              typeof result === "object" &&
              "tools" in result &&
              Array.isArray(result.tools)
            ) {
              pendingInitializeError = null;
              connected = true;
              failed = false;
              count += result.tools.length;
              update({ state: "connected", toolCount: count, httpStatus: null, error: null });
            }
          }),
          transport.onError(failure),
          transport.onClose(() => {
            if (failed) return;
            if (!connected && pendingInitializeError !== null) {
              failure(pendingInitializeError);
              return;
            }
            if (!closing && requests.size > 0) {
              failure(
                Object.assign(new Error("MCP connection closed"), {
                  name: "McpConnectionClosedError",
                }),
              );
              return;
            }
            update({ state: "disconnected", toolCount: null, httpStatus: null, error: null });
          }),
        ];
        const start = transport.start.bind(transport);
        const send = transport.send.bind(transport);
        const close = transport.close.bind(transport);
        transport.start = async () => {
          lastUnauthorizedStatus = null;
          update({ state: "connecting", toolCount: null, httpStatus: null, error: null });
          try {
            await start();
          } catch (error) {
            failure(error);
            throw error;
          }
        };
        transport.send = async (message, sendOptions) => {
          // 只有客户端请求同时带 `method` 和 `id`；该判断同时把 `params` 收窄到请求类型上。
          const request =
            "method" in message && "id" in message
              ? { method: message.method, id: message.id, params: message.params }
              : null;
          const observedMethod = request === null ? null : toObservedMcpMethod(request.method);
          const requestId = request === null ? undefined : normalizeJsonRpcRequestId(request.id);
          if (request !== null && observedMethod !== null && requestId !== undefined) {
            requests.set(requestId, observedMethod);
            const { params } = request;
            if (
              observedMethod === "tools/list" &&
              (!params || typeof params !== "object" || !("cursor" in params))
            )
              count = 0;
          }
          try {
            await send(message, sendOptions);
          } catch (error) {
            if (observedMethod === "initialize" && isHttp400Error(error)) {
              if (requestId !== undefined) requests.delete(requestId);
              pendingInitializeError = error;
            } else {
              failure(error);
            }
            throw error;
          }
        };
        transport.close = async () => {
          closing = true;
          if (!failed && !connected && pendingInitializeError !== null) {
            failure(pendingInitializeError);
          }
          try {
            await close();
          } finally {
            for (const cleanup of cleanups) cleanup();
          }
        };
        return transport;
      };

      await createToolSearchExtension()(nativeApi);
      const factory: ExtensionFactory = createMcpExtension({
        loadConfig: () => ({ servers: [], errors: [], autoEnableCodemode: false }),
        createTransport,
        logPath: join(options.agentDirectory, "mcp.log"),
      });
      await factory(nativeApi);
    },
  };
}

/** Stops a turn's readiness wait on cancellation; Pi still owns background connection cleanup. */
async function waitForRegistration(pending: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!signal) {
    await pending;
    return;
  }
  let abort: (() => void) | undefined;
  try {
    await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason ?? new Error("MCP 连接等待已取消。"));
        signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

/** Uses stable app IDs as Pi server names; free-form display names remain searchable metadata. */
function toPiConfig(server: McpServerDetail, managedOAuth: boolean): McpServerConfig {
  const common = {
    enabled: server.enabled,
    exposure: "deferred" as const,
    description: server.name,
    timeout: 120,
  };
  return server.transport === "stdio"
    ? { ...common, command: server.command, args: [...server.args], env: { ...server.env } }
    : {
        ...common,
        url: server.url,
        // Public Pi config disables its native OAuth when Authorization is declared. No sentinel
        // goes on the wire; the custom transport supplies the app-owned provider instead.
        headers: { ...server.headers, ...(managedOAuth ? { Authorization: "" } : {}) },
      };
}

function toObservedMcpMethod(method: string): ObservedMcpMethod | null {
  return method === "initialize" || method === "server/discover" || method === "tools/list"
    ? method
    : null;
}

/** Matches Pi's numeric JSON-RPC ID normalization for servers that echo numeric IDs as strings. */
function normalizeJsonRpcRequestId(id: unknown): unknown {
  return typeof id === "string" && /^(0|[1-9]\d*)$/.test(id) ? Number(id) : id;
}

function isHttp400Error(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === 400
  );
}

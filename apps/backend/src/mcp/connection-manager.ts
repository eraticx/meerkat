import { createHash } from "node:crypto";
import { delimiter } from "node:path";

import { parseCommandPrefixes, resolveLoginShellPath } from "@meerkat/agent-tools";
import {
  createRegisteredTool,
  describeAgentTool,
  getToolRegistrationMetadata,
  type AgentTool,
  type AgentToolExecutionContext,
  type AgentToolSet,
  type ToolResult,
} from "@meerkat/tool-execution";
import {
  connectMcpSession,
  type McpToolDiscoveryPage,
  type McpToolSession,
} from "@meerkat/mcp-client";
import type { McpConnectionStatus, McpServerDetail } from "@meerkat/protocol";

import { getLogger } from "../logging.js";
import type { McpServerService } from "./configure.js";
import { describeMcpConnectionFailure } from "./connection-error.js";

const log = getLogger("mcp.connection");

/** Idle period after the last MCP operation before a shared connection is closed. */
export const MCP_IDLE_TIMEOUT_MS = 10 * 60 * 1_000;

interface ManagedConnection {
  readonly key: string;
  readonly server: McpServerDetail;
  session: McpToolSession | null;
  connecting: Promise<McpToolSession> | null;
  readonly catalog: Map<string, AgentTool>;
  readonly pages: AgentToolSet[];
  sessionCatalogLoaded: boolean;
  activeOperations: number;
  bindingCount: number;
  retired: boolean;
  lastUsedAt: number;
  lastToolCount: number | null;
  status: McpConnectionStatus["state"];
  lastHttpStatus: number | null;
  lastError: string | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closing: Promise<void> | null;
}

/** Controls whether an acquired MCP session discovers one page or its complete catalog. */
export type McpDiscoveryMode = "lazy" | "eager";

interface ManagedBindingState {
  closed: boolean;
}

/** Session-facing MCP tool binding backed by a Backend-shared connection. */
export interface ManagedMcpToolSession {
  readonly tools: AgentToolSet;
  discoverNext: (signal?: AbortSignal) => Promise<McpToolDiscoveryPage>;
  /** Releases the Session binding without closing the shared connection. */
  close: () => Promise<void>;
}

/**
 * Owns on-demand MCP connections for the Backend process.
 *
 * One configured server and configuration fingerprint share a single underlying connection.
 * Session bindings keep their own tool definitions and route every execution through their
 * Pi execution service. Connections are closed after ten minutes without discovery or calls.
 */
export class McpConnectionManager {
  private readonly connections = new Map<string, ManagedConnection>();
  private closed = false;

  public constructor(
    private readonly servers: McpServerService,
    private readonly idleTimeoutMs: number = MCP_IDLE_TIMEOUT_MS,
  ) {}

  /**
   * Acquires a Session-facing binding and connects only when the server is first needed.
   *
   * @param serverId - Stable configured MCP server ID.
   * @param signal - Optional cancellation signal for connection setup.
   * @returns A binding whose close method only releases the caller's view.
   * @throws When the server is missing, disabled or cannot be connected.
   */
  public async acquire(serverId: string, signal?: AbortSignal): Promise<ManagedMcpToolSession> {
    const server = this.servers.getServer(serverId);
    if (!server || !server.enabled) throw new Error("指定的 MCP 服务不存在或未启用。");
    return this.acquireConfiguration(server, signal);
  }

  /**
   * Acquires a binding for an already loaded configuration snapshot.
   *
   * @param server - Sensitive configuration kept inside Backend; never returned to callers.
   * @param signal - Optional cancellation signal for connection setup.
   * @returns A shared-session binding scoped to the configuration fingerprint.
   */
  public async acquireConfiguration(
    server: McpServerDetail,
    signal?: AbortSignal,
    discoveryMode: McpDiscoveryMode = "eager",
  ): Promise<ManagedMcpToolSession> {
    if (this.closed) throw new Error("MCP 连接管理器已关闭。");
    const fingerprint = fingerprintConfiguration(server);
    const key = `${server.id}:${fingerprint}`;
    let connection = this.connections.get(key);
    if (connection?.retired) {
      this.removeConnection(connection);
      connection = undefined;
    }
    if (!connection) {
      connection = {
        key,
        server,
        session: null,
        connecting: null,
        catalog: new Map(),
        pages: [],
        sessionCatalogLoaded: false,
        activeOperations: 0,
        bindingCount: 0,
        retired: false,
        lastUsedAt: Date.now(),
        lastToolCount: null,
        status: "disconnected",
        lastHttpStatus: null,
        lastError: null,
        idleTimer: null,
        closing: null,
      };
      this.connections.set(key, connection);
    }
    connection.activeOperations += 1;
    try {
      await this.ensureConnected(connection, signal, discoveryMode === "eager");
    } finally {
      connection.activeOperations -= 1;
      connection.lastUsedAt = Date.now();
      this.scheduleIdleClose(connection);
    }

    connection.bindingCount += 1;
    const binding: ManagedBindingState = { closed: false };
    const tools: Record<string, AgentTool> = {};
    for (const [name, tool] of connection.catalog) {
      tools[name] = this.bindTool(connection, binding, name, tool);
    }
    const pages = connection.pages.map((page) => this.bindPage(connection, binding, page));
    let nextPage = 0;
    return {
      tools,
      discoverNext: async (discoverSignal) => {
        if (binding.closed) throw new Error("MCP 工具绑定已关闭。");
        if (nextPage < pages.length) {
          connection.activeOperations += 1;
          connection.lastUsedAt = Date.now();
          try {
            const page = pages[nextPage++] ?? {};
            return {
              tools: page,
              nextCursor:
                nextPage < pages.length || !connection.sessionCatalogLoaded ? "more" : null,
            };
          } finally {
            connection.activeOperations -= 1;
            connection.lastUsedAt = Date.now();
            this.scheduleIdleClose(connection);
          }
        }
        if (connection.sessionCatalogLoaded) return { tools: {}, nextCursor: null };
        const page = await this.discoverNext(connection, discoverSignal);
        const boundPage = this.bindPage(connection, binding, page.tools);
        pages.push(boundPage);
        nextPage += 1;
        return { tools: boundPage, nextCursor: page.nextCursor };
      },
      close: async () => {
        if (binding.closed) return;
        binding.closed = true;
        connection.bindingCount -= 1;
        if (
          connection.retired &&
          connection.bindingCount === 0 &&
          connection.activeOperations === 0
        ) {
          await this.closeConnection(connection);
          this.removeConnection(connection);
          return;
        }
        this.scheduleIdleClose(connection);
      },
    };
  }

  /** @returns Runtime status for the currently persisted configuration generation. */
  public getStatus(server: McpServerDetail): McpConnectionStatus {
    const connection = this.connections.get(`${server.id}:${fingerprintConfiguration(server)}`);
    return connection && !connection.retired
      ? {
          state: connection.status,
          toolCount: connection.lastToolCount,
          httpStatus: connection.lastHttpStatus,
          error: connection.lastError,
        }
      : { state: "disconnected", toolCount: null, httpStatus: null, error: null };
  }

  /** Retires existing configuration generations after a server is edited, disabled or deleted. */
  public retireServer(serverId: string): void {
    for (const connection of this.connections.values()) {
      if (connection.server.id !== serverId) continue;
      connection.retired = true;
      this.removeConnection(connection);
      if (connection.bindingCount === 0 && connection.activeOperations === 0) {
        void this.closeConnection(connection).finally(() => {
          this.removeConnection(connection);
        });
      }
    }
  }

  /** Closes every shared MCP connection during Backend shutdown. */
  public async closeAll(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const connections = [...this.connections.values()];
    for (const connection of connections) connection.retired = true;
    await Promise.allSettled(connections.map((connection) => this.closeConnection(connection)));
    this.connections.clear();
  }

  private async ensureConnected(
    connection: ManagedConnection,
    signal?: AbortSignal,
    loadCatalog = false,
  ): Promise<McpToolSession> {
    if (connection.closing) {
      await connection.closing;
      if (connection.retired) throw new Error("MCP 连接已停止。");
    }
    if (connection.session) {
      if (loadCatalog && !connection.sessionCatalogLoaded) {
        await this.loadCatalog(connection, connection.session, signal);
      }
      return connection.session;
    }
    if (!connection.connecting) {
      connection.status = "connecting";
      connection.lastHttpStatus = null;
      connection.lastError = null;
      connection.connecting = (async () => {
        const configuration = await prepareConnectionConfiguration(connection.server);
        const session = await connectMcpSession(configuration, signal, {
          toolNamespace: connection.server.id,
          ...this.servers.oauth.connectionOptions(connection.server, true, signal),
        });
        return session;
      })();
    }
    try {
      const session = await connection.connecting;
      if (connection.closing || connection.retired) {
        await session.close().catch(() => undefined);
        throw new Error("MCP 连接已停止。");
      }
      connection.session = session;
      connection.status = "connected";
      connection.lastUsedAt = Date.now();
      if (loadCatalog) {
        try {
          await this.loadCatalog(connection, session, signal);
        } catch (error) {
          await session.close().catch(() => undefined);
          connection.session = null;
          throw error;
        }
      }
      this.scheduleIdleClose(connection);
      return connection.session;
    } catch (error) {
      const failure = describeMcpConnectionFailure(error);
      connection.status = "failed";
      connection.lastHttpStatus = failure.httpStatus;
      connection.lastError = failure.reason;
      if (!signal?.aborted && !connection.closing && !connection.retired)
        log.error("MCP server connection failed", {
          serverId: connection.server.id,
          transport: connection.server.transport,
          httpStatus: failure.httpStatus,
        });
      throw error;
    } finally {
      connection.connecting = null;
    }
  }

  private async loadCatalog(
    connection: ManagedConnection,
    session: McpToolSession,
    signal?: AbortSignal,
  ): Promise<void> {
    while (!connection.sessionCatalogLoaded) {
      const page = await session.discoverNext(signal);
      this.recordDiscoveredPage(connection, page);
    }
  }

  private bindTool(
    connection: ManagedConnection,
    binding: ManagedBindingState,
    name: string,
    definition: AgentTool,
  ): AgentTool {
    return createRegisteredTool({
      name,
      label: definition.label,
      description: definition.description,
      inputSchema: definition.inputSchema,
      ...(definition.outputSchema === undefined ? {} : { outputSchema: definition.outputSchema }),
      ...(definition.annotations ? { annotations: definition.annotations } : {}),
      ...(getToolRegistrationMetadata(definition) ?? {}),
      execute: (input: unknown, context: AgentToolExecutionContext) =>
        this.executeTool(connection, binding, name, definition, input, context),
    });
  }

  private bindPage(
    connection: ManagedConnection,
    binding: ManagedBindingState,
    page: AgentToolSet,
  ): AgentToolSet {
    return Object.fromEntries(
      Object.entries(page).map(([name, tool]) => [
        name,
        this.bindTool(connection, binding, name, tool),
      ]),
    );
  }

  private async discoverNext(
    connection: ManagedConnection,
    signal?: AbortSignal,
  ): Promise<McpToolDiscoveryPage> {
    const session = await this.ensureConnected(connection, signal);
    connection.activeOperations += 1;
    connection.lastUsedAt = Date.now();
    try {
      const page = await session.discoverNext(signal);
      this.recordDiscoveredPage(connection, page);
      return page;
    } finally {
      connection.activeOperations -= 1;
      connection.lastUsedAt = Date.now();
      this.scheduleIdleClose(connection);
    }
  }

  private recordDiscoveredPage(connection: ManagedConnection, page: McpToolDiscoveryPage): void {
    for (const [name, tool] of Object.entries(page.tools)) {
      const previous = connection.catalog.get(name);
      if (previous && !sameToolDescriptor(name, previous, tool)) {
        throw new Error(`MCP 工具 ${name} 的定义已变化。`);
      }
      if (!previous) connection.catalog.set(name, tool);
    }
    connection.pages.push(page.tools);
    connection.lastToolCount = connection.catalog.size;
    if (page.nextCursor === null) connection.sessionCatalogLoaded = true;
  }

  private async *executeTool(
    connection: ManagedConnection,
    binding: ManagedBindingState,
    name: string,
    expected: AgentTool,
    input: unknown,
    context: AgentToolExecutionContext,
  ): AsyncGenerator<ToolResult> {
    if (binding.closed) throw new Error("MCP 工具绑定已关闭。");
    connection.activeOperations += 1;
    connection.lastUsedAt = Date.now();
    try {
      const session = await this.ensureConnected(connection, context.abortSignal);
      const definition = session.tools[name];
      if (!definition?.hasExecutor) throw new Error(`MCP 工具 ${name} 不可用。`);
      if (!sameToolDescriptor(name, expected, definition)) {
        throw new Error(`MCP 工具 ${name} 的定义已变化。`);
      }
      const result = definition.run(input, context);
      if (isAsyncIterable(result)) {
        for await (const output of result) yield output;
      } else {
        yield await result;
      }
    } finally {
      connection.activeOperations -= 1;
      connection.lastUsedAt = Date.now();
      this.scheduleIdleClose(connection);
    }
  }

  private scheduleIdleClose(connection: ManagedConnection): void {
    if (connection.idleTimer) clearTimeout(connection.idleTimer);
    if (connection.retired && connection.bindingCount === 0 && connection.activeOperations === 0) {
      void this.closeConnection(connection).finally(() => {
        this.removeConnection(connection);
      });
      return;
    }
    if (!connection.session || connection.activeOperations > 0) return;
    const delay = Math.max(0, connection.lastUsedAt + this.idleTimeoutMs - Date.now());
    connection.idleTimer = setTimeout(() => {
      connection.idleTimer = null;
      if (connection.activeOperations > 0) {
        this.scheduleIdleClose(connection);
      } else if (Date.now() - connection.lastUsedAt >= this.idleTimeoutMs) {
        void this.closeConnection(connection);
      } else {
        this.scheduleIdleClose(connection);
      }
    }, delay);
    connection.idleTimer.unref?.();
  }

  private async closeConnection(connection: ManagedConnection): Promise<void> {
    if (connection.closing) return connection.closing;
    connection.closing = this.closeConnectionInternal(connection);
    try {
      await connection.closing;
    } finally {
      connection.closing = null;
    }
  }

  private removeConnection(connection: ManagedConnection): void {
    if (this.connections.get(connection.key) === connection) {
      this.connections.delete(connection.key);
    }
  }

  private async closeConnectionInternal(connection: ManagedConnection): Promise<void> {
    if (connection.idleTimer) {
      clearTimeout(connection.idleTimer);
      connection.idleTimer = null;
    }
    const session = connection.session;
    connection.session = null;
    connection.sessionCatalogLoaded = false;
    connection.status = "disconnected";
    connection.lastHttpStatus = null;
    connection.lastError = null;
    if (session) await session.close().catch(() => undefined);
    const connecting = connection.connecting;
    if (connecting && !session) {
      try {
        const pendingSession = await connecting;
        await pendingSession.close().catch(() => undefined);
      } catch {
        // The pending connection owns its own transport cleanup on initialization failure.
      }
    }
  }
}

function sameToolDescriptor(name: string, left: AgentTool, right: AgentTool): boolean {
  const leftDescriptor = describeAgentTool(name, left);
  const rightDescriptor = describeAgentTool(name, right);
  return (
    leftDescriptor.version === rightDescriptor.version &&
    leftDescriptor.schemaFingerprint === rightDescriptor.schemaFingerprint &&
    stableSerialize(left.outputSchema) === stableSerialize(right.outputSchema) &&
    stableSerialize(left.annotations) === stableSerialize(right.annotations) &&
    leftDescriptor.description === rightDescriptor.description &&
    leftDescriptor.capability === rightDescriptor.capability &&
    leftDescriptor.risk === rightDescriptor.risk
  );
}

function fingerprintConfiguration(server: McpServerDetail): string {
  return createHash("sha256").update(stableSerialize(server)).digest("hex");
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${stableSerialize(nested)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Normalizes a STDIO command line and adds host search paths without persisting either change. */
async function prepareConnectionConfiguration(server: McpServerDetail): Promise<McpServerDetail> {
  if (server.transport !== "stdio") return server;
  const commands = parseCommandPrefixes(server.command);
  const parsedCommand = commands?.[0];
  const command = parsedCommand?.[0];
  if (commands?.length !== 1 || !parsedCommand || !command) {
    throw new Error("STDIO MCP 启动命令必须是单个命令，不能包含 Shell 运算符或变量展开。");
  }
  const inlineArgs = parsedCommand.slice(1);
  const loginShellPath = await resolveLoginShellPath(process.env);
  const path = mergeSearchPaths(server.env["PATH"], loginShellPath, process.env["PATH"]);
  return {
    ...server,
    command,
    args: [...inlineArgs, ...server.args],
    ...(path ? { env: { ...server.env, PATH: path } } : {}),
  };
}

function mergeSearchPaths(...values: Array<string | undefined>): string {
  return [
    ...new Set(values.flatMap((value) => value?.split(delimiter) ?? []).filter(Boolean)),
  ].join(delimiter);
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
}

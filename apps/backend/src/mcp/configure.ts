import { randomBytes } from "node:crypto";

import type {
  CreateMcpServerRequest,
  McpServer,
  McpServerDetail,
  UpdateMcpServerRequest,
} from "@meerkat/protocol";

import type { MeerkatConfig } from "../storage/config.js";
import type { MeerkatConfigStore } from "../storage/config-store.js";
import {
  McpConnectionManager,
  type ManagedMcpToolSession,
  type McpDiscoveryMode,
} from "./connection-manager.js";

type StoredMcpServer = MeerkatConfig["mcpServers"][string];

/** Signals that an MCP configuration mutation targets a server that no longer exists. */
export class McpServerNotFoundError extends Error {}

/** Signals that an MCP server name conflicts with another configured server. */
export class DuplicateMcpServerNameError extends Error {}

/** Owns persisted MCP declarations and their Backend-scoped on-demand connections. */
export class McpServerService {
  private config: MeerkatConfig;
  private readonly connections: McpConnectionManager;
  private readonly runtimeStatuses = new Map<symbol, Map<string, McpServer["connection"]>>();
  private pendingMutation: Promise<void> = Promise.resolve();
  private sessionInvalidator: ((serverId: string, enabled: boolean) => Promise<void>) | null = null;

  public constructor(private readonly configStore: MeerkatConfigStore) {
    this.config = configStore.get();
    this.connections = new McpConnectionManager(this);
  }

  /** Registers the Backend callback that refreshes loaded Session tool definitions. */
  public setSessionInvalidator(
    invalidator: (serverId: string, enabled: boolean) => Promise<void>,
  ): void {
    this.sessionInvalidator = invalidator;
  }

  /** @returns Configured MCP servers in persisted insertion order without secret values. */
  public listServers(): McpServer[] {
    return Object.entries(this.config.mcpServers).map(([id, server]) => {
      const detail = { id, ...server } as McpServerDetail;
      if (!server.enabled) {
        return toMcpServer(id, server, disconnectedStatus());
      }
      const runtime = this.runtimeStatus(id);
      const diagnostic = this.connections.getStatus(detail);
      const connection =
        runtime && (runtime.state !== "disconnected" || diagnostic.state === "disconnected")
          ? runtime
          : diagnostic;
      return toMcpServer(id, server, connection);
    });
  }

  /**
   * Returns one MCP server including environment or HTTP header values for explicit editing.
   *
   * @param serverId - Stable configured server ID.
   * @returns Sensitive server details, or null when the server does not exist.
   */
  public getServer(serverId: string): McpServerDetail | null {
    const server = this.config.mcpServers[serverId];
    return server ? { id: serverId, ...server } : null;
  }

  /**
   * Persists one STDIO or Streamable HTTP MCP server declaration.
   *
   * @param request - Validated transport-specific configuration and enabled state.
   * @returns Created non-sensitive server metadata with a stable ID.
   * @throws {DuplicateMcpServerNameError} When another server uses the same normalized name.
   */
  public async createServer(request: CreateMcpServerRequest): Promise<McpServer> {
    return this.runSerializedMutation(async () => {
      if (hasServerName(this.config.mcpServers, request.name)) {
        throw new DuplicateMcpServerNameError();
      }
      let id: string;
      do {
        id = randomBytes(8).toString("hex");
      } while (this.config.mcpServers[id]);
      const server: StoredMcpServer = request;
      await this.persistServers({ ...this.config.mcpServers, [id]: server });
      await this.sessionInvalidator?.(id, server.enabled);
      return toMcpServer(id, server, disconnectedStatus());
    });
  }

  /**
   * Replaces one MCP server declaration and allows changing its transport.
   *
   * @param serverId - Stable configured server ID.
   * @param request - Complete replacement configuration.
   * @returns Updated non-sensitive server metadata.
   * @throws {McpServerNotFoundError} When the server no longer exists.
   * @throws {DuplicateMcpServerNameError} When another server uses the same normalized name.
   */
  public async updateServer(serverId: string, request: UpdateMcpServerRequest): Promise<McpServer> {
    return this.runSerializedMutation(async () => {
      if (!this.config.mcpServers[serverId]) throw new McpServerNotFoundError();
      if (hasServerName(this.config.mcpServers, request.name, serverId)) {
        throw new DuplicateMcpServerNameError();
      }
      const server: StoredMcpServer = request;
      await this.persistServers({ ...this.config.mcpServers, [serverId]: server });
      this.connections.retireServer(serverId);
      await this.sessionInvalidator?.(serverId, server.enabled);
      return toMcpServer(
        serverId,
        server,
        server.enabled
          ? this.connections.getStatus({ id: serverId, ...server })
          : disconnectedStatus(),
      );
    });
  }

  /**
   * Permanently removes one MCP server declaration.
   *
   * @param serverId - Stable configured server ID.
   * @throws {McpServerNotFoundError} When the server no longer exists.
   */
  public async deleteServer(serverId: string): Promise<void> {
    await this.runSerializedMutation(async () => {
      if (!this.config.mcpServers[serverId]) throw new McpServerNotFoundError();
      const servers = Object.fromEntries(
        Object.entries(this.config.mcpServers).filter(([id]) => id !== serverId),
      );
      await this.persistServers(servers);
      this.connections.retireServer(serverId);
      await this.sessionInvalidator?.(serverId, false);
    });
  }

  /**
   * Acquires a Session-facing tool binding backed by the shared on-demand connection.
   *
   * @param serverId - Stable configured server ID.
   * @param signal - Optional cancellation signal for initial connection and discovery.
   * @param allowDisabled - Allows the explicit settings-page connection test to use a disabled server.
   * @returns A binding released by the Session without closing an active shared connection.
   * @throws {McpServerNotFoundError} When the configuration no longer exists.
   */
  public async acquireTools(
    serverId: string,
    signal?: AbortSignal,
    allowDisabled = false,
    discoveryMode: McpDiscoveryMode = "eager",
  ): Promise<ManagedMcpToolSession> {
    const server = this.getServer(serverId);
    if (!server) throw new McpServerNotFoundError();
    if (!server.enabled && !allowDisabled) throw new Error("指定的 MCP 服务未启用。");
    return this.connections.acquireConfiguration(server, signal, discoveryMode);
  }

  /** Tracks one Pi runtime's non-sensitive transport status; close releases only that runtime. */
  public registerRuntimeStatus() {
    const key = Symbol();
    const statuses = new Map<string, McpServer["connection"]>();
    this.runtimeStatuses.set(key, statuses);
    let closed = false;
    return {
      update: (serverId: string, status: McpServer["connection"]) => {
        if (!closed && this.config.mcpServers[serverId]?.enabled) statuses.set(serverId, status);
      },
      close: () => {
        closed = true;
        this.runtimeStatuses.delete(key);
      },
    };
  }

  /** Reports a connected runtime first, then pending/failed states across loaded sessions. */
  private runtimeStatus(serverId: string): McpServer["connection"] | null {
    const priority = { connected: 3, connecting: 2, failed: 1, disconnected: 0 };
    let current: McpServer["connection"] | null = null;
    for (const statuses of this.runtimeStatuses.values()) {
      const status = statuses.get(serverId);
      if (status && (!current || priority[status.state] >= priority[current.state]))
        current = status;
    }
    return current;
  }

  /** Closes all diagnostic MCP transports before Backend storage shuts down. */
  public closeConnections(): Promise<void> {
    this.runtimeStatuses.clear();
    return this.connections.closeAll();
  }

  private async persistServers(mcpServers: MeerkatConfig["mcpServers"]): Promise<void> {
    this.config = await this.configStore.update((current) => ({ ...current, mcpServers }));
  }

  private runSerializedMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const result = this.pendingMutation.then(mutation);
    this.pendingMutation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function toMcpServer(
  id: string,
  server: StoredMcpServer,
  connection: McpServer["connection"],
): McpServer {
  if (server.transport === "streamable-http") {
    return {
      id,
      name: server.name,
      transport: server.transport,
      url: server.url,
      headerCount: Object.keys(server.headers).length,
      enabled: server.enabled,
      connection,
    };
  }
  return {
    id,
    name: server.name,
    transport: server.transport,
    command: server.command,
    argumentCount: server.args.length,
    environmentVariableCount: Object.keys(server.env).length,
    enabled: server.enabled,
    connection,
  };
}

function disconnectedStatus(): McpServer["connection"] {
  return { state: "disconnected", toolCount: null, httpStatus: null, error: null };
}

function hasServerName(
  servers: MeerkatConfig["mcpServers"],
  name: string,
  excludedId?: string,
): boolean {
  const normalizedName = name.toLowerCase();
  return Object.entries(servers).some(
    ([id, server]) => id !== excludedId && server.name.toLowerCase() === normalizedName,
  );
}

import { randomBytes } from "node:crypto";

import {
  discoverMcpOAuth,
  fetchManagedMcp,
  isMcpOAuthEndpoint,
  McpAuthRequiredError,
  McpHttpError,
  McpOAuthFlowError,
  prepareMcpOAuthSignIn,
  refreshMcpOAuthGrant,
  type AuthProvider,
  type McpOAuthGrant,
  type McpOAuthTarget,
  type McpToolSessionOptions,
} from "@meerkat/mcp-client";
import type {
  McpOAuthAttemptStatus,
  McpOAuthMode,
  McpOAuthStartResponse,
  McpOAuthStatus,
  McpServerDetail,
} from "@meerkat/protocol";

import {
  describeMcpOAuthFailure,
  McpCredentialUnavailableError,
  McpOAuthDiagnosticError,
  McpOAuthOperationError,
  type McpOAuthDiagnostic,
} from "./oauth-error.js";
import { McpOAuthVault } from "./oauth-vault.js";

const ATTEMPT_TIMEOUT_MS = 5 * 60_000;
const DISCOVERY_TIMEOUT_MS = 16_000;
const REFRESH_SKEW_MS = 30_000;
const idle = { state: "idle" } as const;

type HttpServer = Extract<McpServerDetail, { transport: "streamable-http" }>;
type CredentialMarker = McpOAuthMode | "pending-persistent" | "temporary-pending-persistent";

interface OAuthHooks {
  readonly marker: (serverId: string) => CredentialMarker | undefined;
  readonly setMarker: (serverId: string, value: CredentialMarker | undefined) => Promise<void>;
  readonly mutate: <T>(action: () => Promise<T>) => Promise<T>;
  readonly changed: (serverId: string) => Promise<void>;
}

interface Attempt {
  readonly id: string;
  readonly mode: McpOAuthMode;
  readonly controller: AbortController;
  status: McpOAuthAttemptStatus;
  ready: Promise<McpOAuthStartResponse>;
  done: Promise<void>;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** Owns setting-page sign-in, credential generations, and serialized refresh/removal per server. */
export class McpOAuthService {
  private readonly vault: McpOAuthVault;
  private readonly attempts = new Map<string, Attempt>();
  private readonly active = new Set<Promise<void>>();
  private readonly ephemeral = new Map<string, McpOAuthGrant>();
  private readonly states = new Map<string, McpOAuthStatus>();
  private readonly offers = new Map<string, McpOAuthTarget>();
  private readonly generations = new Map<string, symbol>();
  private readonly recordWork = new Map<string, Promise<unknown>>();
  private readonly removing = new Set<string>();
  private closed = false;

  public constructor(
    private readonly hooks: OAuthHooks,
    credentialsDirectory: string,
  ) {
    this.vault = new McpOAuthVault(credentialsDirectory);
  }

  /** Returns only the non-sensitive OAuth projection; never performs I/O or starts discovery. */
  public status(server: McpServerDetail): McpOAuthStatus | null {
    return oauthEligible(server) ? (this.states.get(server.id) ?? idle) : null;
  }

  /** Captures the configuration/authorization generation for an existing connection. */
  public generation(serverId: string): symbol | undefined {
    return this.generations.get(serverId);
  }

  /** Checks takeover separately from URL eligibility so an HTTP edit cannot restore Pi credentials. */
  public isManaged(server: McpServerDetail): boolean {
    return (
      server.transport === "streamable-http" &&
      !hasExplicitAuthorization(server) &&
      this.mode(server.id) !== undefined
    );
  }

  /**
   * Creates the shared bearer provider for one current declaration. Diagnostics also discover OAuth
   * on unclaimed servers (without reading any Pi credential). Legacy sessions keep Pi's provider.
   */
  public connectionOptions(
    server: McpServerDetail,
    diagnostic: boolean,
    signal?: AbortSignal,
  ): Pick<McpToolSessionOptions, "authProvider" | "fetch"> {
    if (!oauthEligible(server)) return {};
    const managed = this.isManaged(server);
    if (!managed && !diagnostic) return {};
    const { id, url } = server;
    const generation = this.generation(id);
    const token: AuthProvider["token"] = async () => {
      try {
        this.requireCurrent(id, generation);
        if (!managed) return undefined;
        return await this.withRecord(id, async () => {
          this.requireCurrent(id, generation);
          const grant = await this.load(id, url);
          if (!grant) return undefined;
          const expiresAt = grant.tokens.expiresAt;
          let usable: McpOAuthGrant | null = grant;
          if (
            expiresAt !== undefined &&
            expiresAt <= Date.now() + REFRESH_SKEW_MS &&
            grant.tokens.refreshToken
          ) {
            try {
              usable = await this.refresh(id, grant);
            } catch (error) {
              // A transient network error must not reject a token that has not expired yet.
              if (!(error instanceof McpOAuthFlowError) || expiresAt <= Date.now()) throw error;
            }
          }
          this.requireCurrent(id, generation);
          if (
            !usable ||
            (usable.tokens.expiresAt !== undefined && usable.tokens.expiresAt <= Date.now())
          ) {
            return undefined;
          }
          const current = this.states.get(id)?.state;
          const mode = this.mode(id);
          if (mode && (!current || current === "idle" || current === "storage-unavailable")) {
            this.states.set(id, { state: "authorized", mode });
          }
          return usable.tokens.accessToken;
        });
      } catch (error) {
        throw this.connectionError(id, generation, error);
      }
    };
    const onUnauthorized: NonNullable<AuthProvider["onUnauthorized"]> = async (context) => {
      const status = context.response.status;
      try {
        this.requireCurrent(id, generation);
        const authenticate = context.response.headers.get("www-authenticate");
        if (managed && status === 401 && context.token !== undefined) {
          const refreshed = await this.withRecord(id, async () => {
            this.requireCurrent(id, generation);
            const grant = await this.load(id, url);
            if (!grant) return null;
            return grant.tokens.accessToken === context.token ? this.refresh(id, grant) : grant;
          });
          this.requireCurrent(id, generation);
          if (refreshed) return;
        }
        if (diagnostic) {
          const oauth = await this.diagnose(server, generation, status, authenticate, signal);
          if (oauth) throw new McpOAuthDiagnosticError(oauth, status);
        }
        throw new McpHttpError(
          status,
          managed ? "MCP 服务拒绝了当前授权，请在设置中测试连接。" : "MCP 服务需要身份认证。",
        );
      } catch (error) {
        throw this.connectionError(id, generation, error, status);
      }
    };
    return {
      authProvider: { token, onUnauthorized },
      ...(managed ? { fetch: fetchManagedMcp } : {}),
    };
  }

  /** Clears stale challenges once a current declaration actually succeeds. */
  public diagnosticSucceeded(server: McpServerDetail): void {
    const current = this.states.get(server.id);
    if (current && current.state !== "authorized") this.states.delete(server.id);
    if (this.mode(server.id) !== "temporary") this.offers.delete(server.id);
  }

  /** Classifies a final 401 after the transport has already attempted silent refresh. */
  public async finalDiagnostic(
    server: McpServerDetail,
    generation: symbol | undefined,
    error: unknown,
    signal?: AbortSignal,
  ): Promise<McpOAuthDiagnostic | null> {
    if (signal?.aborted || !oauthEligible(server) || this.generation(server.id) !== generation)
      return null;
    if (error instanceof McpOAuthDiagnosticError) return error.oauth;
    if (error instanceof McpAuthRequiredError) {
      return this.diagnose(server, generation, error.status, error.wwwAuthenticate, signal);
    }
    return null;
  }

  /** Starts or reuses an explicit attempt for a verified target. Never opens the browser itself. */
  public start(server: McpServerDetail, mode: McpOAuthMode): Promise<McpOAuthStartResponse> {
    const { id } = server;
    const generation = this.generation(id);
    this.requireCurrent(id, generation);
    if (!server.enabled || !oauthEligible(server)) throw conflict("该 MCP 服务未启用 OAuth 授权。");
    const existing = this.attempts.get(id);
    if (existing && isPending(existing.status)) {
      if (existing.mode !== mode || existing.status.state === "saving") {
        throw conflict("该 MCP 服务已有正在进行的授权。");
      }
      return existing.ready;
    }
    const target = this.offers.get(id);
    if (!target?.supported || target.serverUrl !== server.url)
      throw conflict("请先测试连接以验证 OAuth 授权服务器。");

    const controller = new AbortController();
    const attempt: Attempt = {
      id: randomBytes(8).toString("hex"),
      mode,
      controller,
      status: { state: "waiting" },
      timer: setTimeout(() => this.abortAttempt(attempt, "expired"), ATTEMPT_TIMEOUT_MS),
      ready: Promise.resolve({ attemptId: "", authorizationUrl: null }),
      done: Promise.resolve(),
    };
    attempt.timer.unref();
    this.attempts.set(id, attempt);
    const prepare = this.prepare(server, attempt, target, generation);
    attempt.done = prepare
      .then(async ({ completion }) => {
        const grant = await completion;
        await this.hooks.mutate(async () => {
          await this.withRecord(id, async () => {
            this.requireCurrent(id, generation);
            controller.signal.throwIfAborted();
            // The callback was consumed and the bound code exchanged. Cancellation stops here;
            // config edits and removal wait for the same serialized commit boundary.
            attempt.status = { state: "saving" };
            clearTimeout(attempt.timer);
            await this.commit(id, mode, grant);
          });
          this.advance(id);
          this.states.set(id, { state: "authorized", mode });
          if (mode === "temporary") this.offers.set(id, target);
          // A failed runtime refresh does not undo the credential that was already committed.
          await this.hooks.changed(id).catch(() => undefined);
        });
        attempt.status = { state: "authorized" };
      })
      .catch((error: unknown) => {
        if (isPending(attempt.status))
          attempt.status = { state: "failed", message: describeMcpOAuthFailure(error) };
      })
      .finally(() => clearTimeout(attempt.timer));
    this.active.add(attempt.done);
    void attempt.done.finally(() => this.active.delete(attempt.done));
    attempt.ready = prepare.then(({ authorizationUrl }) => ({
      attemptId: attempt.id,
      authorizationUrl,
    }));
    return attempt.ready;
  }

  /** @returns The attempt outcome without the browser URL or any remote response fields. */
  public getAttempt(serverId: string, attemptId: string): McpOAuthAttemptStatus {
    return this.requireAttempt(serverId, attemptId).status;
  }

  /** Cancels a pending browser step; a credential commit that already started cannot be cancelled. */
  public cancel(serverId: string, attemptId: string): void {
    const attempt = this.requireAttempt(serverId, attemptId);
    if (attempt.status.state === "saving") throw conflict("正在安全保存 OAuth 授权，请稍候。");
    this.abortAttempt(attempt, "cancelled");
  }

  /** Marks existing transports stale and rejects late results from a replaced configuration. */
  public configurationChanged(serverId: string): void {
    const attempt = this.attempts.get(serverId);
    if (attempt) this.abortAttempt(attempt, "cancelled");
    this.advance(serverId);
  }

  /**
   * Blocks authorization and refresh until credentials and their declaration update are settled.
   * @param serverId - Stable service ID, even if the current transport is no longer OAuth eligible.
   * @param updateConfiguration - Persists the change after clearing credentials, in the config mutation queue.
   * @throws {McpOAuthOperationError} When durable credentials cannot be confirmed removed.
   */
  public async clear(serverId: string, updateConfiguration: () => Promise<void>): Promise<void> {
    const attempt = this.attempts.get(serverId);
    if (attempt) this.abortAttempt(attempt, "cancelled");
    this.removing.add(serverId);
    try {
      await this.withRecord(serverId, async () => {
        if (this.mightHavePersistentRecord(serverId)) await this.vault.remove(serverId);
        this.ephemeral.delete(serverId);
        this.advance(serverId);
      });
      await updateConfiguration();
    } catch (error) {
      if (!(error instanceof McpCredentialUnavailableError)) throw error;
      this.storageUnavailable(serverId);
      throw new McpOAuthOperationError("storage-unavailable", error.message);
    } finally {
      this.removing.delete(serverId);
    }
  }

  /** Drops completed attempts for a deleted declaration after the config commit. */
  public forget(serverId: string): void {
    this.attempts.delete(serverId);
    this.states.delete(serverId);
    this.offers.delete(serverId);
  }

  /** Rejects new attempts and waits for active credential work before Backend shutdown. */
  public async close(): Promise<void> {
    this.closed = true;
    for (const attempt of this.attempts.values()) this.abortAttempt(attempt, "cancelled");
    await Promise.allSettled([...this.active, ...this.recordWork.values()]);
    this.ephemeral.clear();
  }

  private async prepare(
    server: HttpServer,
    attempt: Attempt,
    target: McpOAuthTarget,
    generation: symbol | undefined,
  ) {
    const { id } = server;
    const signal = attempt.controller.signal;
    let previous: McpOAuthGrant | null;
    try {
      previous = await this.withRecord(id, async () => {
        this.requireCurrent(id, generation);
        signal.throwIfAborted();
        if (attempt.mode === "temporary" && !this.mightHavePersistentRecord(id)) {
          // The durable marker is written before the first possible secure write.
          return this.ephemeral.get(id) ?? null;
        }
        const stored = await this.vault.read(id);
        if (attempt.mode === "temporary" && stored)
          throw conflict("该服务已有持久授权，请恢复凭证库后重试。");
        return stored ?? this.ephemeral.get(id) ?? null;
      });
    } catch (error) {
      if (error instanceof McpCredentialUnavailableError) {
        if (this.generation(id) === generation) this.storageUnavailable(id);
        throw new McpOAuthOperationError("storage-unavailable", error.message);
      }
      throw error;
    }
    try {
      this.requireCurrent(id, generation);
      return await prepareMcpOAuthSignIn(target, previous, signal);
    } catch (error) {
      if (error instanceof McpOAuthFlowError || error instanceof McpOAuthOperationError) {
        throw conflict(error.message);
      }
      throw conflict("无法启动 MCP 浏览器授权，请重试。");
    }
  }

  private async commit(id: string, mode: McpOAuthMode, grant: McpOAuthGrant): Promise<void> {
    const previous = this.hooks.marker(id);
    if (mode === "temporary") {
      // Recheck if this service could have a durable record before changing its ownership.
      if (this.mightHavePersistentRecord(id) && (await this.vault.read(id))) {
        throw conflict("该服务已有持久授权，不能切换为临时授权。");
      }
      if (previous !== mode) await this.hooks.setMarker(id, mode);
      this.ephemeral.set(id, grant);
      return;
    }
    const wasPersistent = previous === "persistent";
    const inMemory = this.mode(id) === "temporary";
    if (!wasPersistent) {
      // Write intent makes any orphaned secure record discoverable for cleanup without adopting it.
      await this.hooks.setMarker(
        id,
        inMemory ? "temporary-pending-persistent" : "pending-persistent",
      );
    }
    try {
      await this.vault.write(id, grant);
    } catch (error) {
      if (!wasPersistent && (await this.vault.read(id).catch(() => undefined)) === null) {
        await this.hooks.setMarker(id, inMemory ? "temporary" : undefined).catch(() => undefined);
      }
      this.storageUnavailable(id);
      throw error;
    }
    if (!wasPersistent) {
      try {
        await this.hooks.setMarker(id, "persistent");
      } catch (error) {
        // Only this attempt's write can exist here. If its removal fails, leave the intent tracked.
        await this.vault
          .remove(id)
          .then(() => this.hooks.setMarker(id, inMemory ? "temporary" : undefined))
          .catch(() => undefined);
        throw error;
      }
    }
    this.ephemeral.delete(id);
  }

  private async diagnose(
    server: HttpServer,
    generation: symbol | undefined,
    status: number,
    authenticate: string | null,
    signal?: AbortSignal,
  ): Promise<McpOAuthDiagnostic | null> {
    this.requireCurrent(server.id, generation);
    const deadline = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
    let target: McpOAuthTarget | null;
    try {
      target = await discoverMcpOAuth(
        server.url,
        status,
        authenticate,
        signal ? AbortSignal.any([signal, deadline]) : deadline,
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (!deadline.aborted) throw error;
      return null;
    }
    this.requireCurrent(server.id, generation);
    if (!target) {
      this.offers.delete(server.id);
      const current = this.states.get(server.id)?.state;
      if (current === "required" || current === "unsupported") this.states.delete(server.id);
      return null;
    }
    this.offers.set(server.id, target);
    // A periodic/test read must not hide a vault failure before the user has retried the vault.
    const current = this.states.get(server.id);
    const oauth: McpOAuthDiagnostic = !target.supported
      ? { state: "unsupported" }
      : current?.state === "storage-unavailable" && current.temporaryAllowed
        ? current
        : { state: "required", reauthorize: target.insufficientScope || this.isManaged(server) };
    this.states.set(server.id, oauth);
    return oauth;
  }

  private async load(id: string, url: string): Promise<McpOAuthGrant | null> {
    const mode = this.mode(id);
    const grant = mode === "persistent" ? await this.vault.read(id) : this.ephemeral.get(id);
    if (!grant || new URL(grant.serverUrl).href !== new URL(url).href) return null;
    return grant;
  }

  private async refresh(id: string, grant: McpOAuthGrant): Promise<McpOAuthGrant | null> {
    const updated = await refreshMcpOAuthGrant(grant);
    if (!updated) return null;
    if (this.mode(id) === "persistent") await this.vault.write(id, updated);
    else this.ephemeral.set(id, updated);
    return updated;
  }

  private storageUnavailable(id: string): McpOAuthDiagnostic {
    const value = {
      state: "storage-unavailable",
      temporaryAllowed: !this.mightHavePersistentRecord(id),
    } as const;
    this.states.set(id, value);
    return value;
  }

  private mode(id: string): McpOAuthMode | undefined {
    const marker = this.hooks.marker(id);
    if (marker === "pending-persistent") return undefined;
    return marker === "temporary-pending-persistent" ? "temporary" : marker;
  }

  private mightHavePersistentRecord(id: string): boolean {
    const marker = this.hooks.marker(id);
    return marker !== undefined && marker !== "temporary";
  }

  private connectionError(
    id: string,
    generation: symbol | undefined,
    error: unknown,
    status?: number,
  ): unknown {
    if (!(error instanceof McpCredentialUnavailableError) || this.generation(id) !== generation)
      return error;
    return new McpOAuthDiagnosticError(this.storageUnavailable(id), status ?? null);
  }

  private requireCurrent(id: string, generation: symbol | undefined): void {
    if (this.closed || this.removing.has(id) || this.generation(id) !== generation) {
      throw conflict("MCP 服务配置或授权状态已变化，请重试。");
    }
  }

  private advance(id: string): void {
    this.generations.set(id, Symbol());
    this.states.delete(id);
    this.offers.delete(id);
  }

  private requireAttempt(id: string, attemptId: string): Attempt {
    const attempt = this.attempts.get(id);
    if (!attempt || attempt.id !== attemptId)
      throw new McpOAuthOperationError("not-found", "找不到该 MCP 授权尝试。");
    return attempt;
  }

  private abortAttempt(attempt: Attempt, state: "cancelled" | "expired"): void {
    if (attempt.status.state !== "waiting") return;
    attempt.status = { state };
    clearTimeout(attempt.timer);
    attempt.controller.abort();
  }

  private withRecord<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = this.recordWork.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(action);
    this.recordWork.set(id, next);
    void next
      .finally(() => {
        if (this.recordWork.get(id) === next) this.recordWork.delete(id);
      })
      .catch(() => undefined);
    return next;
  }
}

/** Does not affect the behavior of stdio, plain HTTP outside loopback, or user-owned static credentials. */
function oauthEligible(server: McpServerDetail): server is HttpServer {
  return (
    server.transport === "streamable-http" &&
    isMcpOAuthEndpoint(server.url) &&
    !hasExplicitAuthorization(server)
  );
}

function hasExplicitAuthorization(server: HttpServer): boolean {
  return Object.keys(server.headers).some((key) => key.toLowerCase() === "authorization");
}

function isPending(status: McpOAuthAttemptStatus): boolean {
  return status.state === "waiting" || status.state === "saving";
}

function conflict(message: string): McpOAuthOperationError {
  return new McpOAuthOperationError("conflict", message);
}

import { apiErrorResponseSchema, type ApiErrorCode } from "@meerkat/protocol";

const SESSION_TOKEN_QUERY_PARAMETER = "access_token";

/** Authenticated loopback connection supplied by a Desktop or CLI host. */
export interface MeerkatClientConnection {
  readonly url: string;
  readonly token: string;
}

/** Optional bounded retry used only for idempotent reads during Backend startup. */
export interface MeerkatReadRetryPolicy {
  readonly attempts: number;
  readonly delayMs: number;
}

/** Stable API failure shared by Desktop and CLI consumers. */
export class MeerkatApiError extends Error {
  public constructor(
    public readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "MeerkatApiError";
  }
}

let connection: MeerkatClientConnection | null = null;
let readRetry: MeerkatReadRetryPolicy | null = null;
let connectionScope = new AbortController();

/**
 * Configures the process-local Backend connection used by all client functions.
 * A valid replacement cancels shared native-body reads associated with the previous connection.
 *
 * @param value - Loopback URL and either an empty development token or a 32+ character token.
 * @param retry - Optional retry policy applied only to GET and HEAD transport failures.
 * @throws When the URL is not an unauthenticated loopback HTTP origin or token shape is invalid.
 */
export function configureMeerkatClient(
  value: MeerkatClientConnection,
  retry?: MeerkatReadRetryPolicy,
): void {
  const next = validateConnection(value);
  const nextRetry = retry ? validateRetryPolicy(retry) : null;
  connectionScope.abort(new Error("Backend connection replaced."));
  connectionScope = new AbortController();
  connection = next;
  readRetry = nextRetry;
}

/** Clears a stale connection and cancels shared native-body reads before its host replaces the Backend process. */
export function resetMeerkatClient(): void {
  connectionScope.abort(new Error("Backend connection reset."));
  connectionScope = new AbortController();
  connection = null;
  readRetry = null;
}

/** Internal identity/lifetime for shared immutable-body reads; never exposes the connection's credentials. */
export function getMeerkatConnectionScope(): AbortSignal {
  requireConnection();
  return connectionScope.signal;
}

/**
 * Builds an absolute Backend URL for a relative API path.
 *
 * @param path - API path beginning with a slash.
 * @param includeSessionToken - Whether a browser-managed resource URL needs query authentication.
 * @returns Absolute loopback URL for the configured Backend.
 */
export function buildBackendUrl(path: string, includeSessionToken = false): string {
  if (!path.startsWith("/")) throw new Error("Backend API paths must begin with a slash.");
  const current = requireConnection();
  const url = new URL(`${current.url}${path}`);
  if (includeSessionToken && current.token) {
    url.searchParams.set(SESSION_TOKEN_QUERY_PARAMETER, current.token);
  }
  return url.toString();
}

/**
 * Sends one authenticated request and normalizes transport and public Backend failures.
 *
 * @param path - API path beginning with a slash.
 * @param init - Optional Fetch request options, including cancellation.
 * @returns Successful raw response for endpoint-specific protocol validation.
 * @throws {MeerkatApiError} When the Backend is unavailable or returns an invalid error payload.
 */
export async function request(path: string, init?: RequestInit): Promise<Response> {
  const current = requireConnection();
  const headers = new Headers(init?.headers);
  if (current.token) headers.set("Authorization", `Bearer ${current.token}`);

  let response: Response;
  try {
    response = await fetchWithRetry(path, init, headers);
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new MeerkatApiError("INTERNAL_ERROR", "无法连接到 Meerkat Backend。");
  }
  if (response.ok) return response;

  try {
    const { error } = apiErrorResponseSchema.parse(await response.json());
    throw new MeerkatApiError(error.code, error.message);
  } catch (error) {
    if (error instanceof MeerkatApiError) throw error;
    throw new MeerkatApiError("INTERNAL_ERROR", "Backend 返回了无法识别的错误。");
  }
}

async function fetchWithRetry(
  path: string,
  init: RequestInit | undefined,
  headers: Headers,
): Promise<Response> {
  const method = init?.method?.toUpperCase() ?? "GET";
  const policy = method === "GET" || method === "HEAD" ? readRetry : null;
  const attempts = policy?.attempts ?? 1;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetch(buildBackendUrl(path), { ...init, headers });
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      lastError = error;
      if (attempt + 1 < attempts && policy) await wait(policy.delayMs, init?.signal);
    }
  }
  throw lastError;
}

function wait(milliseconds: number, signal: AbortSignal | null | undefined): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timeout = globalThis.setTimeout(finish, milliseconds);
    const handleAbort = () => finish();
    function finish() {
      globalThis.clearTimeout(timeout);
      signal?.removeEventListener("abort", handleAbort);
      resolve();
    }
    signal?.addEventListener("abort", handleAbort, { once: true });
  });
}

function requireConnection(): MeerkatClientConnection {
  if (!connection) {
    throw new MeerkatApiError("INTERNAL_ERROR", "Meerkat Backend 尚未完成连接配置。");
  }
  return connection;
}

function validateConnection(value: MeerkatClientConnection): MeerkatClientConnection {
  const url = new URL(value.url);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.username ||
    url.password ||
    (url.pathname !== "/" && url.pathname !== "") ||
    (value.token.length > 0 && value.token.length < 32)
  ) {
    throw new Error("Meerkat Backend connection is invalid.");
  }
  return { url: value.url.replace(/\/$/, ""), token: value.token };
}

function validateRetryPolicy(policy: MeerkatReadRetryPolicy): MeerkatReadRetryPolicy {
  if (
    !Number.isSafeInteger(policy.attempts) ||
    policy.attempts < 1 ||
    policy.attempts > 100 ||
    !Number.isSafeInteger(policy.delayMs) ||
    policy.delayMs < 0 ||
    policy.delayMs > 60_000
  ) {
    throw new Error("Meerkat read retry policy is invalid.");
  }
  return policy;
}

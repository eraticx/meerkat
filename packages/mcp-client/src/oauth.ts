import { randomBytes } from "node:crypto";

import type { McpFetch } from "@earendil-works/pi-mcp";
import {
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
  exchangeAuthorizationCode,
  OAuthCallbackServer,
  OAuthError,
  OAuthRegistrationError,
  parseWwwAuthenticate,
  refreshAuthorization,
  registerClient,
  selectResource,
  startAuthorization,
  stepUpScope,
  type AuthorizationServerMetadata,
  type OAuthClientInformationFull,
  type OAuthTokens,
} from "@earendil-works/pi-mcp/oauth";

const LOOPBACK = "127.0.0.1";
const CALLBACK_PATH = "/callback";
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 256 * 1024;

/** Minimal application-owned grant, independent of Pi's OAuth state or pending PKCE verifier. */
export interface McpOAuthGrant {
  readonly serverUrl: string;
  readonly resource: string;
  readonly issuer: string;
  readonly tokenEndpoint: string;
  readonly tokenAuthMethods?: readonly string[] | undefined;
  readonly client: {
    readonly id: string;
    readonly secret?: string | undefined;
    readonly redirectUri: string;
    readonly tokenAuthMethod?: string | undefined;
  };
  readonly tokens: {
    readonly accessToken: string;
    readonly refreshToken?: string | undefined;
    readonly expiresAt?: number | undefined;
    readonly scope?: string | undefined;
  };
}

/** Validated, short-lived discovery result pinned for one explicit sign-in. */
export interface McpOAuthTarget {
  readonly serverUrl: string;
  readonly resource: string;
  readonly metadata: AuthorizationServerMetadata;
  readonly scope?: string;
  readonly insufficientScope: boolean;
  readonly supported: boolean;
}

/** A fixed, public-safe authorization failure; never contains a remote response or URL. */
export class McpOAuthFlowError extends Error {}

/** Identifies loopback endpoints that can use unencrypted HTTP on the local machine only. */
export function isMcpOAuthEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    secureEndpoint(url, isLoopback(url.hostname));
    return true;
  } catch {
    return false;
  }
}

/** Disallows redirects on requests carrying managed MCP credentials. */
export const fetchManagedMcp: McpFetch = (url, init) => fetch(url, { ...init, redirect: "error" });

/**
 * Checks a 401 or explicit insufficient-scope challenge using standard MCP discovery.
 * @returns The bound OAuth target, or null for an unrelated or unverified authentication failure.
 */
export async function discoverMcpOAuth(
  serverUrl: string,
  status: number,
  authenticate: string | null,
  signal: AbortSignal,
): Promise<McpOAuthTarget | null> {
  const challenge = parseWwwAuthenticate(authenticate);
  const insufficientScope = status === 403 && challenge.error === "insufficient_scope";
  if ((status !== 401 && !insufficientScope) || !isMcpOAuthEndpoint(serverUrl)) return null;
  const local = isLoopback(new URL(serverUrl).hostname);
  const fetch = oauthFetch(local);
  try {
    const resourceMetadata = await discoverProtectedResourceMetadata(serverUrl, {
      ...(challenge.resourceMetadataUrl
        ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
        : {}),
      fetch,
      signal,
    });
    const resource = selectResource(serverUrl, resourceMetadata);
    // This client selects the first advertised issuer and never silently tries another account.
    const issuer = resourceMetadata.authorization_servers?.[0];
    if (!resource || !issuer) return null;
    secureEndpoint(resource, local);
    secureEndpoint(issuer, local);
    if (new URL(issuer).search) return null;
    const metadata = await discoverAuthorizationServerMetadata(issuer, { fetch, signal });
    if (!metadata) return null;
    secureEndpoint(metadata.authorization_endpoint, local);
    secureEndpoint(metadata.token_endpoint, local);
    if (metadata.registration_endpoint) secureEndpoint(metadata.registration_endpoint, local);
    const scope = challenge.scope || resourceMetadata.scopes_supported?.join(" ");
    return {
      serverUrl,
      resource,
      metadata,
      ...(scope ? { scope } : {}),
      insufficientScope,
      supported: Boolean(
        metadata.registration_endpoint &&
        metadata.response_types_supported.includes("code") &&
        metadata.code_challenge_methods_supported?.includes("S256"),
      ),
    };
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

/** A prepared browser step; completion owns and closes the one-shot loopback listener. */
export interface McpOAuthBrowserStep {
  readonly authorizationUrl: string;
  readonly completion: Promise<McpOAuthGrant>;
}

/**
 * Uses the SDK's DCR, PKCE and loopback callback against the verified issuer and resource.
 * @param target - Validated metadata from a current MCP challenge.
 * @param previous - Existing grant; only a registration bound to the same resource can be reused.
 * @param signal - Cancels requests and closes the loopback listener.
 * @returns The browser URL and the callback/exchange result, without writing any persistent state.
 */
export async function prepareMcpOAuthSignIn(
  target: McpOAuthTarget,
  previous: McpOAuthGrant | null,
  signal: AbortSignal,
): Promise<McpOAuthBrowserStep> {
  if (!target.supported)
    throw new McpOAuthFlowError("此服务不支持 Meerkat 的 OAuth 客户端注册方式。");
  signal.throwIfAborted();
  const { metadata, resource } = target;
  const prior =
    previous?.issuer === metadata.issuer &&
    previous.resource === resource &&
    previous.serverUrl === target.serverUrl
      ? previous
      : null;
  const port = prior ? callbackPort(prior.client.redirectUri) : undefined;
  const options = {
    host: LOOPBACK,
    path: CALLBACK_PATH,
    renderPage: () =>
      "<!doctype html><meta charset=utf-8><meta name=referrer content=no-referrer>请返回 Meerkat 查看授权结果。",
  };
  const callback = await OAuthCallbackServer.listen({
    ...options,
    ...(port ? { port } : {}),
  }).catch((error: unknown) => {
    if (port && error instanceof Error && "code" in error && error.code === "EADDRINUSE") {
      return OAuthCallbackServer.listen(options);
    }
    throw error;
  });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= callback.close().catch(() => undefined));
  const abort = () => void close();
  signal.addEventListener("abort", abort, { once: true });
  const cleanup = () => {
    signal.removeEventListener("abort", abort);
    return close();
  };
  try {
    signal.throwIfAborted();
    const fetch = oauthFetch(isLoopback(new URL(target.serverUrl).hostname));
    const scope = target.insufficientScope
      ? stepUpScope(prior?.tokens.scope, target.scope)
      : target.scope;
    const client =
      prior?.client.redirectUri === callback.redirectUrl
        ? clientForSdk(prior)
        : await registerClient(metadata.issuer, {
            metadata,
            clientMetadata: {
              client_name: "Meerkat",
              redirect_uris: [callback.redirectUrl],
              token_endpoint_auth_method: "none",
              grant_types: ["authorization_code", "refresh_token"],
              response_types: ["code"],
            },
            ...(scope ? { scope } : {}),
            fetch,
            signal,
          }).catch((error: unknown) => {
            if (error instanceof OAuthRegistrationError) {
              throw new McpOAuthFlowError("授权服务器未接受 Meerkat 的动态客户端注册。");
            }
            throw error;
          });
    if (client.redirect_uris.length > 0 && !client.redirect_uris.includes(callback.redirectUrl)) {
      throw new McpOAuthFlowError("授权服务器未注册 Meerkat 的本地回调地址。");
    }
    const state = randomBytes(32).toString("base64url");
    const { authorizationUrl, codeVerifier } = await startAuthorization(metadata.issuer, {
      metadata,
      clientInformation: client,
      redirectUrl: callback.redirectUrl,
      ...(scope ? { scope } : {}),
      resource,
      state,
    });
    signal.throwIfAborted();
    const completion = (async () => {
      const response = await callback.waitForCallback(state, CALLBACK_PATH).catch(() => {
        signal.throwIfAborted();
        throw new McpOAuthFlowError("浏览器授权未完成，请重试。");
      });
      if (
        response.state !== state ||
        ((metadata.authorization_response_iss_parameter_supported || response.iss !== undefined) &&
          response.iss !== metadata.issuer)
      ) {
        throw new McpOAuthFlowError("浏览器回调不属于当前 OAuth 授权。");
      }
      const tokens = await exchangeAuthorizationCode(metadata.issuer, {
        metadata,
        clientInformation: client,
        resource,
        code: response.code,
        codeVerifier,
        redirectUrl: callback.redirectUrl,
        fetch,
        signal,
      });
      signal.throwIfAborted();
      return {
        serverUrl: target.serverUrl,
        resource,
        issuer: metadata.issuer,
        tokenEndpoint: metadata.token_endpoint,
        ...(metadata.token_endpoint_auth_methods_supported
          ? { tokenAuthMethods: metadata.token_endpoint_auth_methods_supported }
          : {}),
        client: {
          id: client.client_id,
          ...(client.client_secret ? { secret: client.client_secret } : {}),
          redirectUri: callback.redirectUrl,
          ...(client.token_endpoint_auth_method
            ? { tokenAuthMethod: client.token_endpoint_auth_method }
            : {}),
        },
        tokens: normalizeTokens(tokens, scope),
      } satisfies McpOAuthGrant;
    })().finally(cleanup);
    // The caller may still be preparing its response to the UI when the browser step is cancelled.
    void completion.catch(() => undefined);
    return { authorizationUrl: authorizationUrl.href, completion };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/**
 * Refreshes a grant only at its saved token endpoint; no rediscovery or registration on refresh.
 * @returns A rotated grant, or null when user authorization is required. Transport errors propagate.
 */
export async function refreshMcpOAuthGrant(grant: McpOAuthGrant): Promise<McpOAuthGrant | null> {
  if (!grant.tokens.refreshToken) return null;
  const local = isLoopback(new URL(grant.serverUrl).hostname);
  secureEndpoint(grant.issuer, local);
  secureEndpoint(grant.resource, local);
  secureEndpoint(grant.tokenEndpoint, local);
  try {
    const tokens = await refreshAuthorization(grant.issuer, {
      metadata: {
        issuer: grant.issuer,
        authorization_endpoint: grant.issuer,
        token_endpoint: grant.tokenEndpoint,
        response_types_supported: ["code"],
        ...(grant.tokenAuthMethods
          ? { token_endpoint_auth_methods_supported: [...grant.tokenAuthMethods] }
          : {}),
      },
      clientInformation: clientForSdk(grant),
      resource: grant.resource,
      refreshToken: grant.tokens.refreshToken,
      fetch: oauthFetch(local),
    });
    return { ...grant, tokens: normalizeTokens(tokens, grant.tokens.scope) };
  } catch (error) {
    if (
      error instanceof OAuthError &&
      ["invalid_grant", "invalid_client", "unauthorized_client"].includes(error.code)
    ) {
      return null;
    }
    throw new McpOAuthFlowError("暂时无法刷新 MCP 授权，请重试。");
  }
}

function clientForSdk(grant: McpOAuthGrant): OAuthClientInformationFull {
  return {
    client_id: grant.client.id,
    ...(grant.client.secret ? { client_secret: grant.client.secret } : {}),
    redirect_uris: [grant.client.redirectUri],
    ...(grant.client.tokenAuthMethod
      ? { token_endpoint_auth_method: grant.client.tokenAuthMethod }
      : {}),
  };
}

function normalizeTokens(tokens: OAuthTokens, requestedScope?: string): McpOAuthGrant["tokens"] {
  if (
    tokens.token_type.toLowerCase() !== "bearer" ||
    !/^[A-Za-z0-9._~+/-]+=*$/u.test(tokens.access_token)
  ) {
    throw new McpOAuthFlowError("授权服务器没有返回可用的 Bearer 令牌。");
  }
  const expiresAt =
    tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1_000;
  const scope = tokens.scope ?? requestedScope;
  return {
    accessToken: tokens.access_token,
    ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
    ...(expiresAt !== undefined && Number.isSafeInteger(expiresAt) ? { expiresAt } : {}),
    ...(scope ? { scope } : {}),
  };
}

function callbackPort(value: string): number | undefined {
  const url = new URL(value);
  return url.protocol === "http:" &&
    url.hostname === LOOPBACK &&
    url.pathname === CALLBACK_PATH &&
    url.port
    ? Number(url.port)
    : undefined;
}

function isLoopback(host: string): boolean {
  return host === "localhost" || host === LOOPBACK || host === "[::1]";
}

function secureEndpoint(value: string | URL, local: boolean): URL {
  const url = new URL(value);
  const loopback = isLoopback(url.hostname);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (loopback && !local) ||
    (url.protocol !== "https:" && !(loopback && local && url.protocol === "http:"))
  ) {
    throw new McpOAuthFlowError("OAuth 端点必须使用 HTTPS（本机回环地址除外）。");
  }
  return url;
}

/** Applies TLS, no-redirect, deadline and response-size limits to discovery and token requests. */
function oauthFetch(local: boolean): McpFetch {
  return async (input, init) => {
    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await fetch(secureEndpoint(input, local), {
      ...init,
      redirect: "error",
      signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
    });
    if (!response.body) return response;
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_RESPONSE_BYTES) throw new McpOAuthFlowError("OAuth 响应过大。");
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    return new Response(Buffer.concat(chunks, length), {
      status: response.status,
      headers: response.headers,
    });
  };
}

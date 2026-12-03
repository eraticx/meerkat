/** Where the effective proxy configuration came from. */
export type ProxySource = "environment" | "system" | "none";

/** Proxy configuration that was detected but cannot be applied, so requests connect directly. */
export type UnsupportedProxyKind = "pac" | "socks";

/**
 * Effective proxy routing resolved from one source.
 * Proxy URLs may contain credentials and must only leave the process through {@link summarizeProxySettings}.
 */
export interface ProxySettings {
  source: ProxySource;
  /** Normalized `http(s)://host:port` proxy URL for `http:` targets. */
  httpProxy?: string;
  /** Normalized `http(s)://host:port` proxy URL for `https:` targets. */
  httpsProxy?: string;
  /** Raw bypass rules from the source; built-in local rules are appended when compiled. */
  bypass: readonly string[];
  /** Detected but unsupported configuration that fell back to direct connections. */
  unsupported?: UnsupportedProxyKind;
}

/** Redacted proxy state safe for runtime logs: no credentials, paths or raw rules. */
export interface NetworkProxySummary {
  source: ProxySource;
  /** `host:port` of the proxy for `http:` targets. */
  httpProxy?: string;
  /** `host:port` of the proxy for `https:` targets. */
  httpsProxy?: string;
  bypassRuleCount: number;
  invalidRuleCount: number;
  unsupported?: UnsupportedProxyKind;
  /** Stable detection failure code when system proxy detection fell back to direct connections. */
  errorCode?: string;
}

/** Settings that route every request directly, matching the behavior before proxy support. */
export const DIRECT_PROXY_SETTINGS: ProxySettings = { source: "none", bypass: [] };

/** Outcome of normalizing one proxy address. */
export type ProxyUrlResult =
  { kind: "proxy"; url: string } | { kind: "socks" } | { kind: "invalid" };

/**
 * Normalizes a proxy address into an absolute HTTP(S) URL, keeping embedded credentials.
 *
 * @param value - `host:port` or a URL; a missing scheme defaults to `http://`.
 * @returns `proxy` with the normalized URL, `socks` for SOCKS schemes, or `invalid` otherwise.
 */
export function normalizeProxyUrl(value: string): ProxyUrlResult {
  const trimmed = value.trim();
  if (!trimmed) return { kind: "invalid" };
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { kind: "invalid" };
  }
  if (url.protocol.startsWith("socks")) return { kind: "socks" };
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    return { kind: "invalid" };
  }
  return { kind: "proxy", url: url.href };
}

/**
 * Builds settings from HTTP(S) proxy URLs, omitting absent values.
 *
 * @returns Settings for the source, or `undefined` when neither URL is usable.
 */
export function createProxySettings(
  source: Exclude<ProxySource, "none">,
  httpProxy: string | undefined,
  httpsProxy: string | undefined,
  bypass: readonly string[],
): ProxySettings | undefined {
  if (!httpProxy && !httpsProxy) return undefined;
  return {
    source,
    ...(httpProxy ? { httpProxy } : {}),
    ...(httpsProxy ? { httpsProxy } : {}),
    bypass,
  };
}

/**
 * Reads proxy variables with the same precedence as Undici: lowercase names win.
 * `ALL_PROXY` is ignored because it usually points at a SOCKS proxy.
 *
 * @param environment - Process environment snapshot.
 * @returns Environment settings, or `undefined` when no usable HTTP(S) proxy is configured.
 */
export function readEnvironmentProxySettings(
  environment: Readonly<Record<string, string | undefined>>,
): ProxySettings | undefined {
  const read = (lower: string, upper: string): string | undefined =>
    environment[lower]?.trim() || environment[upper]?.trim() || undefined;
  const toUrl = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    const result = normalizeProxyUrl(value);
    return result.kind === "proxy" ? result.url : undefined;
  };
  const bypass = (read("no_proxy", "NO_PROXY") ?? "")
    .split(/[\s,]+/)
    .filter((rule) => rule.length > 0);
  return createProxySettings(
    "environment",
    toUrl(read("http_proxy", "HTTP_PROXY")),
    toUrl(read("https_proxy", "HTTPS_PROXY")),
    bypass,
  );
}

/**
 * Produces a log-safe description of the effective settings.
 *
 * @param settings - Effective settings.
 * @param invalidRuleCount - Bypass rules skipped because they could not be parsed.
 * @param errorCode - Detection failure code, if detection fell back to direct connections.
 */
export function summarizeProxySettings(
  settings: ProxySettings,
  invalidRuleCount: number,
  errorCode?: string,
): NetworkProxySummary {
  return {
    source: settings.source,
    ...(settings.httpProxy ? { httpProxy: redactProxyUrl(settings.httpProxy) } : {}),
    ...(settings.httpsProxy ? { httpsProxy: redactProxyUrl(settings.httpsProxy) } : {}),
    bypassRuleCount: settings.bypass.length,
    invalidRuleCount,
    ...(settings.unsupported ? { unsupported: settings.unsupported } : {}),
    ...(errorCode ? { errorCode } : {}),
  };
}

function redactProxyUrl(value: string): string {
  const url = new URL(value);
  return `${url.hostname}:${url.port || (url.protocol === "https:" ? "443" : "80")}`;
}

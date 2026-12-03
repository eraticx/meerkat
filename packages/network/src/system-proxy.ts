import { execFile, type ExecFileException } from "node:child_process";

import {
  createProxySettings,
  DIRECT_PROXY_SETTINGS,
  normalizeProxyUrl,
  type ProxySettings,
} from "./proxy-settings.js";

const COMMAND_TIMEOUT_MS = 2_000;
const COMMAND_OUTPUT_LIMIT = 64 * 1024;
const WINDOWS_INTERNET_SETTINGS_KEY =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";

/** Stable, log-safe reasons for failing to read the OS proxy configuration. */
export type ProxyDetectionErrorCode =
  "timeout" | "output_too_large" | "command_not_found" | "command_failed" | "parse_failed";

/** Raised when the OS proxy configuration cannot be read or parsed. */
export class ProxyDetectionError extends Error {
  constructor(readonly code: ProxyDetectionErrorCode) {
    super(`System proxy detection failed: ${code}`);
    this.name = "ProxyDetectionError";
  }
}

/**
 * Reads the current user's OS proxy configuration once.
 * macOS uses `scutil --proxy`, Windows uses the WinINET registry key; other platforms return direct settings.
 *
 * @param platform - Platform to read for; defaults to the current process platform.
 * @returns System settings, or direct settings (possibly marked `unsupported`) when no HTTP(S) proxy is enabled.
 * @throws ProxyDetectionError when the command times out, fails or prints unrecognized output.
 */
export async function readSystemProxySettings(
  platform: NodeJS.Platform = process.platform,
): Promise<ProxySettings> {
  if (platform === "darwin") {
    return parseScutilProxyOutput(await runCommand("/usr/sbin/scutil", ["--proxy"]));
  }
  if (platform === "win32") {
    return parseWindowsInternetSettings(
      await runCommand(windowsRegPath(), ["query", WINDOWS_INTERNET_SETTINGS_KEY]),
    );
  }
  return DIRECT_PROXY_SETTINGS;
}

/**
 * Parses the top-level dictionary printed by `scutil --proxy`; per-interface `__SCOPED__` copies are ignored.
 *
 * @throws ProxyDetectionError with `parse_failed` when the dictionary structure is not recognized.
 */
export function parseScutilProxyOutput(output: string): ProxySettings {
  const values = new Map<string, string>();
  const exceptions: string[] = [];
  let depth = 0;
  let sawRoot = false;
  let arrayKey: string | undefined;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line === "}") {
      depth -= 1;
      if (depth < 0) throw new ProxyDetectionError("parse_failed");
      if (depth === 1) arrayKey = undefined;
      continue;
    }
    const separator = line.indexOf(" : ");
    if (separator < 0) {
      if (depth === 0 && line.startsWith("<dictionary>") && line.endsWith("{")) {
        sawRoot = true;
        depth = 1;
        continue;
      }
      throw new ProxyDetectionError("parse_failed");
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 3).trim();
    if (value.endsWith("{")) {
      if (depth === 1 && value.startsWith("<array>")) arrayKey = key;
      depth += 1;
      continue;
    }
    if (depth === 1) values.set(key, value);
    else if (depth === 2 && arrayKey === "ExceptionsList") exceptions.push(value);
  }
  if (!sawRoot || depth !== 0) throw new ProxyDetectionError("parse_failed");

  const enabled = (key: string): boolean => values.get(key) === "1";
  const proxyFor = (prefix: "HTTP" | "HTTPS"): string | undefined =>
    enabled(`${prefix}Enable`)
      ? toProxyUrl(values.get(`${prefix}Proxy`), values.get(`${prefix}Port`))
      : undefined;
  const bypass = enabled("ExcludeSimpleHostnames") ? [...exceptions, "<local>"] : exceptions;
  const settings = createProxySettings("system", proxyFor("HTTP"), proxyFor("HTTPS"), bypass);
  if (settings) return settings;
  if (enabled("ProxyAutoConfigEnable") || enabled("ProxyAutoDiscoveryEnable")) {
    return { ...DIRECT_PROXY_SETTINGS, unsupported: "pac" };
  }
  if (enabled("SOCKSEnable")) return { ...DIRECT_PROXY_SETTINGS, unsupported: "socks" };
  return DIRECT_PROXY_SETTINGS;
}

/**
 * Parses `reg query` output for the WinINET `Internet Settings` key.
 * Supports `host:port` and per-protocol `http=…;https=…;socks=…` forms of `ProxyServer`.
 */
export function parseWindowsInternetSettings(output: string): ProxySettings {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s+(\S+)\s+REG_\w+\s*(.*)$/.exec(line);
    if (match?.[1]) values.set(match[1].toLowerCase(), (match[2] ?? "").trim());
  }

  const enabled = Number(values.get("proxyenable") ?? "0") === 1;
  const server = enabled ? parseWindowsProxyServer(values.get("proxyserver") ?? "") : undefined;
  const bypass = (values.get("proxyoverride") ?? "")
    .split(";")
    .map((rule) => rule.trim())
    .filter((rule) => rule.length > 0);
  const settings = server
    ? createProxySettings("system", server.http, server.https, bypass)
    : undefined;
  if (settings) return settings;
  if (values.get("autoconfigurl")) return { ...DIRECT_PROXY_SETTINGS, unsupported: "pac" };
  if (server?.socks) return { ...DIRECT_PROXY_SETTINGS, unsupported: "socks" };
  return DIRECT_PROXY_SETTINGS;
}

function parseWindowsProxyServer(value: string): {
  http: string | undefined;
  https: string | undefined;
  socks: boolean;
} {
  if (!value.includes("=")) {
    const url = toProxyUrl(value, undefined);
    return { http: url, https: url, socks: false };
  }
  const result: { http: string | undefined; https: string | undefined; socks: boolean } = {
    http: undefined,
    https: undefined,
    socks: false,
  };
  for (const entry of value.split(";")) {
    const separator = entry.indexOf("=");
    if (separator < 0) continue;
    const scheme = entry.slice(0, separator).trim().toLowerCase();
    const address = entry.slice(separator + 1).trim();
    if (scheme === "http") result.http = toProxyUrl(address, undefined);
    else if (scheme === "https") result.https = toProxyUrl(address, undefined);
    else if (scheme === "socks" && address) result.socks = true;
  }
  return result;
}

function toProxyUrl(host: string | undefined, port: string | undefined): string | undefined {
  const trimmedHost = host?.trim();
  if (!trimmedHost) return undefined;
  const bracketedHost =
    trimmedHost.includes(":") && !trimmedHost.startsWith("[") && port
      ? `[${trimmedHost}]`
      : trimmedHost;
  const result = normalizeProxyUrl(port ? `${bracketedHost}:${port.trim()}` : bracketedHost);
  return result.kind === "proxy" ? result.url : undefined;
}

/** Uses the absolute system path so a `reg` executable earlier in PATH cannot shadow it. */
function windowsRegPath(): string {
  const systemRoot = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"];
  return systemRoot ? `${systemRoot}\\System32\\reg.exe` : "reg.exe";
}

function runCommand(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: "utf8",
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: COMMAND_OUTPUT_LIMIT,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) reject(new ProxyDetectionError(toErrorCode(error)));
        else resolve(stdout);
      },
    );
  });
}

function toErrorCode(error: ExecFileException): ProxyDetectionErrorCode {
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "output_too_large";
  if (error.code === "ENOENT") return "command_not_found";
  if (error.killed) return "timeout";
  return "command_failed";
}

import { BlockList, isIP } from "node:net";

/** Rules that always connect directly regardless of user configuration. */
const BUILT_IN_BYPASS_RULES = ["localhost", "local", "127.0.0.0/8", "::1"];

/** Compiled bypass rules for one proxy configuration. */
export interface ProxyBypassMatcher {
  /**
   * Checks whether a target must bypass the proxy. IP ranges only match IP literal targets; no DNS lookup is done.
   *
   * @param hostname - Target hostname as found in a URL (IPv6 brackets and a trailing dot are tolerated).
   * @param port - Effective target port.
   */
  matches(hostname: string, port: number): boolean;
  /** User rules skipped because they could not be parsed. */
  readonly invalidRuleCount: number;
}

interface HostRule {
  port: number | undefined;
  test(hostname: string): boolean;
}

/**
 * Compiles bypass rules from environment variables, macOS `ExceptionsList` or Windows `ProxyOverride`.
 * Supports `*`, domain suffixes (`example.com`, `.example.com`), `*` globs, `host:port`, CIDR
 * (including macOS shorthand such as `169.254/16`), IP literals and `<local>` (dotless hostnames).
 *
 * @param rules - Raw rules; built-in localhost, `.local` and loopback rules are always added.
 */
export function compileProxyBypass(rules: readonly string[]): ProxyBypassMatcher {
  const blockList = new BlockList();
  const hostRules: HostRule[] = [];
  let matchAll = false;
  let matchSimpleHostnames = false;
  let invalidRuleCount = 0;

  const addRule = (rawRule: string): boolean => {
    const rule = rawRule.trim().toLowerCase();
    if (!rule) return true;
    if (rule === "*") {
      matchAll = true;
      return true;
    }
    if (rule === "<local>") {
      matchSimpleHostnames = true;
      return true;
    }
    if (rule.includes("/")) return addSubnet(blockList, rule);

    const parsed = splitHostAndPort(rule);
    if (!parsed) return false;
    const { host, port } = parsed;
    const family = isIP(host);
    if (family !== 0) {
      if (port === undefined) {
        blockList.addAddress(host, family === 6 ? "ipv6" : "ipv4");
      } else {
        hostRules.push({ port, test: (hostname) => hostname === host });
      }
      return true;
    }
    if (host.includes("*")) {
      if (!/^[a-z\d\-_.*]+$/.test(host)) return false;
      const pattern = new RegExp(
        `^${host.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
      );
      hostRules.push({ port, test: (hostname) => pattern.test(hostname) });
      return true;
    }
    const domain = host.replace(/^\.+/, "").replace(/\.+$/, "");
    if (!domain || !/^[a-z\d\-_.]+$/.test(domain)) return false;
    const suffix = `.${domain}`;
    hostRules.push({
      port,
      test: (hostname) => hostname === domain || hostname.endsWith(suffix),
    });
    return true;
  };

  for (const rule of BUILT_IN_BYPASS_RULES) addRule(rule);
  for (const rule of rules) {
    if (!addRule(rule)) invalidRuleCount += 1;
  }

  return {
    invalidRuleCount,
    matches(hostname, port) {
      if (matchAll) return true;
      const host = normalizeHostname(hostname);
      const family = isIP(host);
      if (family !== 0 && blockList.check(host, family === 6 ? "ipv6" : "ipv4")) return true;
      if (family === 0 && matchSimpleHostnames && !host.includes(".")) return true;
      return hostRules.some(
        (rule) => (rule.port === undefined || rule.port === port) && rule.test(host),
      );
    },
  };
}

function normalizeHostname(hostname: string): string {
  let host = hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host.length > 1 && host.endsWith(".")) host = host.slice(0, -1);
  return host;
}

function splitHostAndPort(rule: string): { host: string; port: number | undefined } | undefined {
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(rule);
  if (bracketed?.[1]) {
    return { host: bracketed[1], port: parsePort(bracketed[2]) };
  }
  if (isIP(rule) === 6) return { host: rule, port: undefined };
  const withPort = /^([^:]+):(\d+)$/.exec(rule);
  if (withPort?.[1]) {
    const port = parsePort(withPort[2]);
    return port === undefined ? undefined : { host: withPort[1], port };
  }
  return rule.includes(":") ? undefined : { host: rule, port: undefined };
}

function parsePort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
}

function addSubnet(blockList: BlockList, rule: string): boolean {
  const [rawAddress, rawPrefix, extra] = rule.split("/");
  if (!rawAddress || !rawPrefix || extra !== undefined || !/^\d+$/.test(rawPrefix)) return false;
  // macOS accepts abbreviated IPv4 networks such as `169.254/16`.
  const address = /^\d+(\.\d+){0,2}$/.test(rawAddress)
    ? [...rawAddress.split("."), "0", "0", "0"].slice(0, 4).join(".")
    : rawAddress.replace(/^\[(.+)\]$/, "$1");
  const family = isIP(address);
  const prefix = Number(rawPrefix);
  if (family === 0 || prefix > (family === 6 ? 128 : 32)) return false;
  try {
    blockList.addSubnet(address, prefix, family === 6 ? "ipv6" : "ipv4");
    return true;
  } catch {
    return false;
  }
}

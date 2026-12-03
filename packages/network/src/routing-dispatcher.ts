import { Agent, Dispatcher, ProxyAgent } from "undici";

import { compileProxyBypass, type ProxyBypassMatcher } from "./proxy-bypass.js";
import type { ProxySettings } from "./proxy-settings.js";

const TCP_KEEP_ALIVE = { keepAlive: true, keepAliveInitialDelay: 5_000 } as const;

/** Pool settings shared by direct and proxied connections. */
const POOL_OPTIONS = {
  allowH2: false,
  maxHeaderSize: 32 * 1024,
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 600_000,
  pipelining: 1,
} as const;

/**
 * Dispatcher that routes each request directly or through the configured HTTP(S) proxy.
 * Settings are fixed at construction; proxy changes require a new instance (an app restart).
 */
export class RoutingDispatcher extends Dispatcher {
  readonly #direct: Agent;
  readonly #httpProxy: ProxyAgent | undefined;
  readonly #httpsProxy: ProxyAgent | undefined;
  readonly #bypass: ProxyBypassMatcher;

  /**
   * @param settings - Effective proxy settings; `source: "none"` creates only the direct pool.
   * @throws InvalidArgumentError from Undici when a proxy URL is rejected.
   */
  constructor(settings: ProxySettings) {
    super();
    this.#bypass = compileProxyBypass(settings.bypass);
    this.#direct = new Agent({ ...POOL_OPTIONS, connect: TCP_KEEP_ALIVE });
    const proxies = new Map<string, ProxyAgent>();
    const proxyFor = (uri: string | undefined): ProxyAgent | undefined => {
      if (!uri) return undefined;
      let proxy = proxies.get(uri);
      if (!proxy) {
        // CONNECT for every target; keep-alive probes apply to the socket opened to the proxy.
        proxy = new ProxyAgent({
          ...POOL_OPTIONS,
          uri,
          proxyTunnel: true,
          proxyTls: TCP_KEEP_ALIVE,
        });
        proxies.set(uri, proxy);
      }
      return proxy;
    };
    this.#httpProxy = proxyFor(settings.httpProxy);
    this.#httpsProxy = proxyFor(settings.httpsProxy);
  }

  /** User bypass rules skipped because they could not be parsed. */
  get invalidBypassRuleCount(): number {
    return this.#bypass.invalidRuleCount;
  }

  override dispatch(
    options: Dispatcher.DispatchOptions,
    handler: Dispatcher.DispatchHandler,
  ): boolean {
    return this.#select(options.origin).dispatch(options, handler);
  }

  override close(): Promise<void>;
  override close(callback: () => void): void;
  override close(callback?: () => void): Promise<void> | void {
    const closed = Promise.all(this.#dispatchers().map((dispatcher) => dispatcher.close())).then(
      () => undefined,
    );
    if (!callback) return closed;
    void closed.then(callback, callback);
  }

  override destroy(error?: Error | null): Promise<void>;
  override destroy(callback: () => void): void;
  override destroy(error: Error | null, callback: () => void): void;
  override destroy(
    errorOrCallback?: Error | null | (() => void),
    callback?: () => void,
  ): Promise<void> | void {
    const error = typeof errorOrCallback === "function" ? null : (errorOrCallback ?? null);
    const done = typeof errorOrCallback === "function" ? errorOrCallback : callback;
    const destroyed = Promise.all(
      this.#dispatchers().map((dispatcher) => dispatcher.destroy(error)),
    ).then(() => undefined);
    if (!done) return destroyed;
    void destroyed.then(done, done);
  }

  #select(origin: string | URL | undefined): Dispatcher {
    if (!origin) return this.#direct;
    let url: URL;
    try {
      url = typeof origin === "string" ? new URL(origin) : origin;
    } catch {
      return this.#direct;
    }
    const proxy =
      url.protocol === "https:"
        ? this.#httpsProxy
        : url.protocol === "http:"
          ? this.#httpProxy
          : undefined;
    if (!proxy) return this.#direct;
    const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
    return this.#bypass.matches(url.hostname, port) ? this.#direct : proxy;
  }

  #dispatchers(): Dispatcher[] {
    return [
      ...new Set<Dispatcher>([this.#direct, this.#httpProxy, this.#httpsProxy].filter(isDefined)),
    ];
  }
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

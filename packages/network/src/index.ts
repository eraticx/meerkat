import { setGlobalDispatcher, type Dispatcher } from "undici";

import {
  DIRECT_PROXY_SETTINGS,
  readEnvironmentProxySettings,
  summarizeProxySettings,
  type NetworkProxySummary,
  type ProxySettings,
} from "./proxy-settings.js";
import { RoutingDispatcher } from "./routing-dispatcher.js";
import { ProxyDetectionError, readSystemProxySettings } from "./system-proxy.js";

export type { NetworkProxySummary, ProxySource, UnsupportedProxyKind } from "./proxy-settings.js";

let proxySettings: ProxySettings = DIRECT_PROXY_SETTINGS;
let proxyInitialized = false;
let sharedDispatcher: RoutingDispatcher | undefined;

/**
 * Resolves proxy settings once (environment variables first, then the OS proxy on macOS/Windows),
 * creates the shared Dispatcher with them and registers it as the global fetch Dispatcher.
 * Proxy changes after startup are not observed; the app must be restarted.
 * Must be called before the first {@link getSharedNetworkDispatcher} call.
 *
 * @returns A redacted summary for logging. Detection failures fall back to direct connections
 * and are reported through `errorCode` instead of rejecting.
 * @throws Error when called twice or after the shared Dispatcher was created (programming error).
 */
export async function initializeNetworkProxy(): Promise<NetworkProxySummary> {
  if (proxyInitialized || sharedDispatcher) {
    throw new Error(
      "Network proxy must be initialized once, before the shared Dispatcher is used.",
    );
  }
  proxyInitialized = true;

  let errorCode: string | undefined;
  let settings = readEnvironmentProxySettings(process.env);
  if (!settings) {
    try {
      settings = await readSystemProxySettings();
    } catch (error) {
      errorCode = error instanceof ProxyDetectionError ? error.code : "detection_failed";
      settings = DIRECT_PROXY_SETTINGS;
    }
  }

  let dispatcher: RoutingDispatcher;
  try {
    proxySettings = settings;
    dispatcher = getRoutingDispatcher();
  } catch {
    // Undici rejected a proxy URL; keep the Backend usable with direct connections.
    errorCode = "proxy_rejected";
    proxySettings = settings = DIRECT_PROXY_SETTINGS;
    dispatcher = getRoutingDispatcher();
  }
  setGlobalDispatcher(dispatcher);
  return summarizeProxySettings(settings, dispatcher.invalidBypassRuleCount, errorCode);
}

/**
 * Returns the process-wide HTTP/1.1 connection pool for model and web requests.
 * Routes through the proxy resolved by {@link initializeNetworkProxy}, or directly when it was not called.
 * Preserves TCP keep-alive probes for long model pauses and caps response headers at 32 KB.
 * Callers own authentication, response decoding, cancellation and request deadlines.
 *
 * @returns A lazily created Dispatcher shared across participating network clients.
 */
export function getSharedNetworkDispatcher(): Dispatcher {
  return getRoutingDispatcher();
}

/**
 * Releases pooled connections and aborts remaining requests during backend shutdown.
 * Safe before the first request or after a previous close; later clients get a new pool.
 * The global fetch Dispatcher keeps pointing at the destroyed instance, so call this only on shutdown.
 *
 * @returns A promise resolved after the current Dispatcher's sockets have been destroyed.
 */
export async function closeSharedNetworkDispatcher(): Promise<void> {
  const dispatcher = sharedDispatcher;
  sharedDispatcher = undefined;
  await dispatcher?.destroy();
}

function getRoutingDispatcher(): RoutingDispatcher {
  sharedDispatcher ??= new RoutingDispatcher(proxySettings);
  return sharedDispatcher;
}

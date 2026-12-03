import { getSharedNetworkDispatcher } from "@meerkat/network";
import { Dispatcher1Wrapper } from "undici";

/**
 * Creates a fetch implementation bound to the shared network Dispatcher.
 * Adapts Undici 8's handler contract for Node.js's built-in fetch without creating a new pool.
 *
 * @param options - Credential stripping and optional HTTP header/body wait limits in milliseconds.
 * The request signal remains responsible for the overall execution deadline.
 * @returns A standard fetch function configured with TCP Keep-Alive.
 */
export function createModelFetch(
  options: { stripAuthorization?: boolean; timeoutMs?: number } = {},
): typeof globalThis.fetch {
  const shared = getSharedNetworkDispatcher();
  const { timeoutMs } = options;
  // 在调度入口覆盖等待时限，避免长时间同步生图受到底层默认超时限制。
  const modelDispatcher =
    timeoutMs === undefined
      ? shared
      : shared.compose(
          (dispatch) => (request, handler) =>
            dispatch({ ...request, headersTimeout: timeoutMs, bodyTimeout: timeoutMs }, handler),
        );
  const dispatcher = new Dispatcher1Wrapper(modelDispatcher);
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!options.stripAuthorization) {
      return globalThis.fetch(input, {
        ...(init as Record<string, unknown>),
        dispatcher,
      } as RequestInit);
    }
    const request = new Request(input, init);
    const headers = new Headers(request.headers);
    headers.delete("authorization");
    return globalThis.fetch(new Request(request, { headers }), {
      dispatcher,
    } as RequestInit);
  }) as typeof globalThis.fetch;
}

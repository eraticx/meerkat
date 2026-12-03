import { useCallback, useLayoutEffect, useRef } from "react";

/** Keeps an event handler's identity stable while invoking the callback from the latest committed render. */
export function useEventCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result {
  const current = useRef(callback);
  useLayoutEffect(() => {
    current.current = callback;
  }, [callback]);
  return useCallback((...args: Args) => current.current(...args), []);
}

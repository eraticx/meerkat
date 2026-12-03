/** Value or reducer accepted by Zustand actions that mirror React setter semantics. */
export type StateUpdate<T> = T | ((current: T) => T);

/** Resolves a direct value or reducer against the current Store value. */
export function resolveStateUpdate<T>(current: T, update: StateUpdate<T>): T {
  return typeof update === "function" ? (update as (value: T) => T)(current) : update;
}

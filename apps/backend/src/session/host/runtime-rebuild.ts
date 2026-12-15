import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentSessionRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import type { PiThinkingLevel } from "@meerkat/protocol";
import { SessionBusyError } from "../errors.js";

/** Host-owned rebuild intent and selection; none of this state changes the persisted Session identity. */
export interface RuntimeRebuildState {
  requested: boolean;
  pending: boolean;
  model?: Model<Api> | undefined;
  thinkingLevel?: PiThinkingLevel | undefined;
}

interface RuntimeRebuildOptions {
  readonly runtime: AgentSessionRuntime;
  readonly invalid: boolean;
  readonly replacement: SessionManager | undefined;
  readonly detach: () => void;
  readonly onBusyChange: () => void;
  readonly initialize: (manager: SessionManager, publish: boolean) => Promise<void>;
  readonly invalidate: (message: string) => void;
}

/**
 * Recreates official SDK instances after Pi is idle, preserving selection on an explicit window replacement.
 * New input/queue mutations must remain blocked while state.pending is true. Failed rebuilds invalidate the Host.
 */
export async function rebuildSessionRuntime(
  state: RuntimeRebuildState,
  options: RuntimeRebuildOptions,
): Promise<void> {
  const session = options.runtime.session;
  const { replacement } = options;
  if (replacement) state.requested = true;
  if (options.invalid) {
    if (replacement) throw new SessionBusyError();
    return;
  }
  if (replacement && (!session.isIdle || state.pending)) throw new SessionBusyError();
  if (!state.requested || !session.isIdle) return;
  if (
    replacement &&
    (replacement.getSessionId() !== session.sessionManager.getSessionId() ||
      session.getSteeringMessages().length ||
      session.getFollowUpMessages().length)
  )
    throw new SessionBusyError();
  state.requested = false;
  state.pending = true;
  options.onBusyChange();
  const manager = replacement ?? session.sessionManager;
  if (replacement) {
    state.model ??= session.model;
    state.thinkingLevel ??= session.thinkingLevel;
  }
  options.detach();
  try {
    await options.runtime.dispose();
    // Provisional window state stays private until input acceptance or operation settlement.
    await options.initialize(manager, replacement === undefined);
  } catch (error) {
    state.requested = true;
    options.invalidate("Session runtime rebuild failed; reload the persisted Session.");
    throw error;
  } finally {
    state.pending = false;
    options.onBusyChange();
  }
}

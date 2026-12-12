import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { Session, SessionUiRequest, SessionHistory } from "@meerkat/protocol";
import type { SessionImageRequests } from "../../image-generation/session.js";
import { createSessionSnapshot, createSessionState } from "./snapshot.js";
import { readSessionPlans } from "../planning/plan-documents.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import type { SessionRunLifecycle } from "../execution/run-lifecycle.js";
import { getSessionProjection } from "../history/projection-index.js";
import { nativePageIdentities } from "../history/native-entry-page.js";
import { readSessionPlanPage } from "../planning/plan-page.js";

interface HostProjectionContext {
  session: AgentSession;
  description: Session;
  ui: SessionUiRequest | null;
  images: SessionImageRequests;
  busy: boolean;
  responding: boolean;
  runs: SessionRunLifecycle;
}

/** Projects current product state identically for initial snapshots and lightweight live frames. */
export class SessionHostProjection {
  private lastPlanState: ReturnType<typeof readSessionPlans> | null = null;

  public constructor(
    private readonly current: () => HostProjectionContext,
    private readonly history: () => SessionHistory,
    private readonly storage: SessionRuntimeStorage,
  ) {}

  /** Captures product state and durable draft previews in one read view. */
  public snapshot(includeStreaming = true) {
    return this.storage.readView(() => this.captureSnapshot(includeStreaming));
  }

  /** Reads append-indexed physical User inputs; a missing index invalidates the Host's projection. */
  public userInputs() {
    const index = getSessionProjection(this.current().session.sessionManager);
    if (!index) throw new Error("Session projection is not bound.");
    return index.userInputs();
  }

  private captureSnapshot(includeStreaming: boolean) {
    const input = this.current();
    const history = this.history();
    const snapshot = createSessionSnapshot(
      input.session,
      input.description,
      input.ui,
      history,
      input.runs.inputs.queueFor(input.session.agent)?.snapshot(),
      includeStreaming,
    );
    return {
      ...snapshot,
      leafId: history.leafId,
      ...this.product(input, true, history.leafId, nativePageIdentities(history)),
      isStreaming: snapshot.isStreaming || input.responding,
      activeRun: this.storage.getActiveRun(input.description.sessionId),
      latestRecordId: this.storage.latestRecordId(input.description.sessionId),
      previews: input.runs.snapshotPreviews(),
    };
  }

  public state() {
    return this.storage.readView(() => this.captureState());
  }

  private captureState() {
    const input = this.current();
    const state = createSessionState(
      input.session,
      input.description,
      input.ui,
      input.runs.inputs.queueFor(input.session.agent)?.snapshot(),
    );
    const leafId = this.storage.latestEntryId(input.description.sessionId);
    return {
      ...state,
      leafId,
      ...this.product(input, false, leafId),
      isStreaming: state.isStreaming || input.responding,
      activeRun: this.storage.getActiveRun(input.description.sessionId),
      latestRecordId: this.storage.latestRecordId(input.description.sessionId),
    };
  }

  private product(
    input: HostProjectionContext,
    checkFiles: boolean,
    leafId: string | null,
    entries?: readonly { id: string }[],
  ) {
    const plans = readSessionPlans(input.session.sessionManager);
    const changed =
      this.lastPlanState?.plans !== plans.plans ||
      this.lastPlanState?.planExecutions !== plans.planExecutions;
    const planPage =
      entries || changed
        ? readSessionPlanPage(this.storage, input.description.sessionId, leafId)
        : undefined;
    // A new subscriber's snapshot must not consume an update still owed to existing subscribers.
    if (!entries && planPage) this.lastPlanState = plans;
    return {
      currentPlanId: plans.currentPlanId,
      currentTaskGroup: this.storage.taskGroups.current(input.description.sessionId),
      ...(planPage ? { planPage } : {}),
      imageRequests: input.images.project(entries, leafId, input.busy, checkFiles),
    };
  }
}

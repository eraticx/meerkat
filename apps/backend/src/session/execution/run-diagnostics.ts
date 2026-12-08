import type { RunHandle } from "@meerkat/protocol";
import { ZodError } from "zod";

import { getLogger } from "../../logging.js";
import { ApiServiceError } from "../../server/errors.js";
import type { RunFailureStage } from "./run-failure.js";
import type { ResponseOperation } from "./response-operation.js";

const runLog = getLogger("session.run");
const modelLog = getLogger("session.model");

export type RunFinalization = "committed" | "pending_recovery" | "failed" | "not_applicable";
export type RunLogStage = RunFailureStage | "post_execution" | "host_settlement";

/** First observed exception or a distinct cleanup failure, with the Run active at the boundary. */
export interface ObservedRunFailure {
  readonly stage: RunLogStage;
  readonly runId: string | null;
  readonly error: unknown;
}

/** Stable context from the completed Host operation, independent of Trace collection. */
export interface RunLogContext {
  readonly sessionId: string;
  readonly runId: string | null;
  readonly operation: string;
  readonly runStatus: RunHandle["status"] | null | undefined;
  readonly finalization: RunFinalization;
}

/** Reports a terminal model/Run failure and each independent cleanup error, without logging expected stops. */
export function reportRunFailures(
  context: RunLogContext,
  response: ResponseOperation,
  first: ObservedRunFailure | null,
  cleanup: readonly ObservedRunFailure[],
): void {
  const stopped =
    context.runStatus === "cancelled" ||
    context.runStatus === "interrupted" ||
    response.abortRequested ||
    response.settledEvent?.aborted === true;
  const closing =
    first && ["post_execution", "tool_recovery", "run_finalization"].includes(first.stage);
  if (!stopped && response.modelFailure && (!first || closing)) {
    modelLog.error("Run model response failed", {
      ...context,
      stage: "model_output",
      errorCode: "MODEL_FAILED",
      ...response.modelFailure,
    });
  } else if (!first && context.runStatus === "failed") {
    runLog.error("Run ended in failure", { ...context, stage: "run_finalization" });
  }
  if (first && (!stopped || closing || !isAbortError(first.error)))
    reportRunFailure(context, first, Boolean(closing));
  for (const failure of cleanup) reportRunFailure(context, failure, true);
}

/** Records the Run stage and a bounded constraint summary without inspecting rejected values. */
export function reportRunFailure(
  context: RunLogContext,
  failure: ObservedRunFailure,
  cleanup: boolean,
): void {
  runLog.error(cleanup ? "Run cleanup failed" : "Run execution failed", {
    ...context,
    runId: failure.runId ?? context.runId,
    stage: failure.stage,
    ...runErrorFields(failure.error),
  });
}

function runErrorFields(error: unknown) {
  try {
    if (error instanceof ApiServiceError) return { errorCode: error.code };
    if (error instanceof ZodError) {
      return {
        errorCode: "VALIDATION_FAILED",
        issueCount: error.issues.length,
        issueCodes: error.issues.slice(0, 8).map(({ code }) => code),
      };
    }
    if (isAbortError(error)) return { errorCode: "ABORTED" };
  } catch {
    // An unusual thrown value must leave Host settlement intact.
  }
  return { errorCode: "UNEXPECTED_ERROR" };
}

function isAbortError(error: unknown): boolean {
  try {
    return (
      typeof error === "object" && error !== null && "name" in error && error.name === "AbortError"
    );
  } catch {
    return false;
  }
}

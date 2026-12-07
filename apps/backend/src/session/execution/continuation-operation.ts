import type { AgentSession, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  CONTINUATION_ENTRY_TYPE,
  continuationDetailsSchema,
  type ContinueSessionResponse,
  type RunHandle,
} from "@meerkat/protocol";
import {
  CONTINUATION_PROMPT,
  continuationHistory,
  resolveContinuation,
} from "../history/continuation.js";
import type { TraceCollector } from "../telemetry/trace-collector.js";
import type { HostOperation } from "../host/host-operation.js";

/** 续写接受点与执行期所需的 Host 钩子；观察器只接收已追加成功的 Entry。 */
interface ContinuationOperationOptions {
  operation: HostOperation;
  runHandle: () => RunHandle;
  runExclusive: (task: () => Promise<void>) => Promise<void>;
  prepare: () => Promise<void>;
  after: () => Promise<void>;
  session: () => AgentSession;
  trace: () => TraceCollector | null;
  recoverTools: () => void;
  isAborted: () => boolean;
  observe: (listener: ((entry: SessionEntry) => void) | null) => void;
}

/** 返回真实标记 ID 后继续托管执行；后续失败被消费并通过 Host 的 SSE/快照呈现。 */
export function startAcceptedContinuation(
  entryId: string,
  options: ContinuationOperationOptions,
): Promise<ContinueSessionResponse> {
  let accepted = false;
  let resolve!: (result: ContinueSessionResponse) => void;
  let reject!: (error: unknown) => void;
  const acceptance = new Promise<ContinueSessionResponse>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  void options
    .runExclusive(async () => {
      await options.prepare();
      const session = options.session();
      resolveContinuation(session.sessionManager, entryId);
      options.recoverTools();
      const { details } = resolveContinuation(session.sessionManager, entryId);
      continuationHistory(session.sessionManager, details);
      options.trace()?.continuation({ requestEntryId: entryId, ...details });
      options.observe((entry) => {
        if (entry.type !== "custom_message" || entry.customType !== CONTINUATION_ENTRY_TYPE) return;
        const parsed = continuationDetailsSchema.safeParse(entry.details);
        if (
          !parsed.success ||
          parsed.data.targetEntryId !== details.targetEntryId ||
          parsed.data.rootEntryId !== details.rootEntryId ||
          parsed.data.recoveryOfEntryId !== details.recoveryOfEntryId
        )
          return;
        options.trace()?.continuation({ continuationEntryId: entry.id });
        if (accepted) return;
        const run = options.runHandle();
        accepted = true;
        options.operation.publishReceipt();
        resolve({ continuationEntryId: entry.id, run });
      });
      await options.operation.withPostExecution(async () => {
        try {
          if (options.isAborted()) throw new Error("Continuation was stopped before acceptance.");
          await session.sendCustomMessage(
            {
              customType: CONTINUATION_ENTRY_TYPE,
              content: CONTINUATION_PROMPT,
              display: false,
              details,
            },
            { triggerTurn: true },
          );
          if (!accepted) throw new Error("Pi did not append the continuation marker.");
        } finally {
          options.observe(null);
        }
      }, options.after);
    })
    .catch((error: unknown) => {
      // The Host reports failures once execution has been detached by the receipt.
      if (!accepted) reject(error);
    });
  return acceptance;
}

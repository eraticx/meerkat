import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSession, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  PLAN_MODE_ENTRY_TYPE,
  PLAN_SELECTION_ENTRY_TYPE,
  PLAN_DOCUMENT_ENTRY_TYPE,
  type QuotedUserMessage,
  type RunAcceptance,
} from "@meerkat/protocol";
import { isPlanInvocation, readSessionMode } from "../planning/planning.js";
import { readSessionPlans } from "../planning/plan-documents.js";
import { restoreRuntimeWindow } from "../runtime/runtime-window.js";
import { prepareSessionReplacement } from "../history/message-replacement.js";
import { getSessionProjection } from "../history/projection-index.js";
import { clearTitleGenerationError } from "./title-state.js";
import { SessionBusyError } from "../errors.js";
import type { SessionHostContent } from "./host-content.js";
import type { HostOperation } from "./host-operation.js";
import type { SessionHostOptions } from "./host-types.js";
import type { UserEntryBindings } from "./user-entry-bindings.js";
import type { UserQuoteBindings } from "./user-quote-bindings.js";
import { replaceLastUserMessage, startSessionPrompt } from "../execution/prompt-operation.js";

interface HostInputOptions {
  readonly session: () => AgentSession;
  readonly operation: HostOperation;
  readonly content: SessionHostContent;
  readonly host: SessionHostOptions;
  readonly entries: UserEntryBindings;
  readonly quotes: UserQuoteBindings;
  readonly agentId: () => string;
  readonly blocked: () => boolean;
  readonly needsRebuild: () => boolean;
  readonly rebuild: () => Promise<void>;
  readonly replaceRuntime: (manager: SessionManager) => Promise<void>;
  readonly observe: (listener: ((entry: SessionEntry) => void) | null) => void;
}

/** Coordinates user input preprocessing, attachment provenance and durable acceptance for one Host. */
export class SessionHostInputs {
  public constructor(private readonly options: HostInputOptions) {}

  /** Starts an exclusive question; acceptance follows the committed original input, not Pi preflight. */
  public prompt(
    text: string,
    images: ImageContent[],
    onSettled: () => void | Promise<void>,
    prepare?: () => Promise<void>,
    quoted?: QuotedUserMessage,
    attachmentIds: readonly string[] = [],
    after?: () => Promise<void>,
  ): Promise<RunAcceptance> {
    const options = this.options;
    if (options.blocked()) throw new SessionBusyError();
    return options.content.runs.inputs.withInput(attachmentIds, () =>
      startSessionPrompt({
        text,
        images,
        quoted,
        quotes: options.quotes,
        operation: options.operation,
        session: options.session,
        isAborted: () => options.operation.abortRequested,
        runExclusive: (task) =>
          options.operation.run("prompt", options.host.models.withModel(options.session(), task)),
        mcp: {
          services: options.host,
          agentId: options.agentId(),
          needsRebuild: options.needsRebuild,
          rebuild: options.rebuild,
        },
        prepare,
        after: async () => {
          await after?.();
          await options.rebuild();
        },
        onSettled,
        observe: options.observe,
        flushPrepared: () => options.content.runs.flushPrepared(),
        runHandle: () => options.content.runs.handle(),
      }),
    );
  }

  /** Replaces the latest accepted turn atomically; pre-acceptance failure preserves the original records. */
  public replace(
    entryId: string,
    text: string,
    onSettled: () => void | Promise<void>,
    quoted?: QuotedUserMessage,
  ): Promise<RunAcceptance> {
    const options = this.options;
    if (
      options.blocked() ||
      options.content.runs.hasPendingWork ||
      options.session().getSteeringMessages().length ||
      options.session().getFollowUpMessages().length
    )
      throw new SessionBusyError();
    let cancel: (() => void) | undefined;
    let runtimeChanged = false;
    const restore = async () => {
      if (!runtimeChanged) return;
      const session = options.session();
      if (!options.host.repository.content.hasReplacement(session.sessionId)) {
        runtimeChanged = false;
        return;
      }
      // Unaccepted preparation is discarded before reloading; the persisted original turn is intact.
      options.content.runs.flushPrepared();
      cancel?.();
      const storage = options.host.repository.runtime;
      await options.replaceRuntime(
        storage.readView(() =>
          restoreRuntimeWindow(
            storage,
            session.sessionId,
            session.sessionManager.getCwd(),
            storage.latestEntryId(session.sessionId),
          ),
        ),
      );
      runtimeChanged = false;
    };
    return replaceLastUserMessage(
      options.session(),
      entryId,
      text,
      (ids) => options.content.attachments.loadImages(ids),
      (nextText, images) =>
        this.prompt(
          nextText,
          images,
          async () => {
            cancel?.();
            await onSettled();
          },
          async () => {
            const previous = options.session();
            const storage = options.host.repository.runtime;
            options.content.runs.tools.reset();
            options.content.runs.flushPrepared();
            const replacement = prepareSessionReplacement(
              storage,
              previous.sessionManager,
              entryId,
            );
            const title =
              getSessionProjection(previous.sessionManager)?.title ?? previous.sessionName ?? null;
            const model = previous.model;
            const thinkingLevel = previous.thinkingLevel;
            const mode = readSessionMode(previous.sessionManager);
            const plans = readSessionPlans(previous.sessionManager);
            const window = storage.readView(() =>
              restoreRuntimeWindow(
                storage,
                previous.sessionId,
                previous.sessionManager.getCwd(),
                replacement.parentId,
                { excludedIds: new Set(replacement.entryIds) },
              ),
            );
            // SDK initialization can append settings; keep them inside the same acceptance transaction.
            cancel = options.host.repository.content.stageReplacement(
              previous.sessionId,
              replacement,
            );
            runtimeChanged = true;
            await options.replaceRuntime(window);
            const session = options.session();
            const projection = getSessionProjection(session.sessionManager);
            if ((projection?.userInputs().count ?? 0) === 0) {
              clearTitleGenerationError(session);
            }
            // Persist the resolved runtime choices on the new path together with the accepted input.
            if (
              title &&
              (projection?.userInputs().count ?? 0) > 0 &&
              (projection?.title ?? session.sessionName ?? null) !== title
            ) {
              session.sessionManager.appendSessionInfo(title);
            }
            if (model) session.sessionManager.appendModelChange(model.provider, model.id);
            session.sessionManager.appendThinkingLevelChange(thinkingLevel);
            session.sessionManager.appendCustomEntry(PLAN_MODE_ENTRY_TYPE, { version: 1, mode });
            for (const plan of plans.plans) {
              if (
                !readSessionPlans(session.sessionManager).plans.some(
                  (saved) => saved.id === plan.id,
                )
              )
                session.sessionManager.appendCustomEntry(PLAN_DOCUMENT_ENTRY_TYPE, {
                  version: 1,
                  plan,
                });
            }
            if (plans.currentPlanId)
              session.sessionManager.appendCustomEntry(PLAN_SELECTION_ENTRY_TYPE, {
                version: 1,
                planId: plans.currentPlanId,
              });
          },
          quoted,
          [],
          restore,
        ),
      quoted,
    ).catch((error: unknown) => {
      cancel?.();
      throw error;
    });
  }

  /** Queues an input without creating a Run; exact queue provenance is consumed only by Pi. */
  public queue(
    mode: "steer" | "follow-up",
    text: string,
    images: ImageContent[],
    quoted: QuotedUserMessage | undefined,
    attachmentIds: readonly string[],
    onAppended?: (entryId: string) => void,
  ): Promise<RunAcceptance> {
    const options = this.options;
    if (
      options.blocked() ||
      options.content.images.active ||
      isPlanInvocation(quoted?.body ?? text)
    )
      throw new SessionBusyError();
    const current = mode === "steer" ? options.content.runs.currentRun : null;
    const run =
      current && current.finishedAt === null ? options.content.runs.getHandle(current.id) : null;
    const session = options.session();
    const discard = onAppended ? options.entries.add(images, onAppended) : () => undefined;
    return options.content.runs.inputs.withInput(
      attachmentIds,
      async () => {
        try {
          const disposition =
            mode === "steer"
              ? await session.steer(text, images)
              : await session.followUp(text, images);
          if (disposition === "handled") discard();
          return { disposition, run: disposition === "queued" ? run : null };
        } catch (error) {
          discard();
          throw error;
        }
      },
      { quoted, discard },
    );
  }
}

import {
  attachmentIdFromText,
  hasSessionInputContent,
  IMAGE_REQUEST_INTENT,
} from "@meerkat/protocol";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSession, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { QuotedUserMessage, RunAcceptance, RunHandle } from "@meerkat/protocol";
import { ZodError } from "zod";

import { SessionMessageReplacementError } from "../errors.js";
import { ApiServiceError } from "../../server/errors.js";
import { getLogger, zodErrorLogFields } from "../../logging.js";
import type { HostOperation } from "../host/host-operation.js";
import type { SessionHostOptions } from "../host/host-types.js";
import { validateSlashMcp } from "../tools/slash-mcp-activation.js";
import type { UserQuoteBindings } from "../host/user-quote-bindings.js";
import { isPlanInvocation, writeSessionMode } from "../planning/planning.js";
import { sessionEntry, sessionBranch } from "../history/session-history.js";

const log = getLogger("session.run");

interface AcceptedPromptOptions<T> {
  readonly sessionId: string;
  readonly operation: HostOperation;
  readonly runExclusive: (task: () => Promise<void>) => Promise<void>;
  readonly before?: () => Promise<void>;
  readonly prepare?: () => Promise<void>;
  readonly prompt: (onAccepted: (result: T) => void) => Promise<void>;
  readonly after?: () => Promise<void>;
  readonly onSettled: () => void | Promise<void>;
}

/** Preserves original image material; transactional replacement belongs to the Host. */
export interface MessageReplacementPreparation {
  readonly images: ImageContent[];
  readonly attachmentIds: string[];
}

/**
 * Runs a prompt in an exclusive Host operation while exposing Pi's preflight acceptance.
 *
 * @param options - Runtime hooks, optional branch preparation and settlement callback.
 * @returns 接受时的回执，执行继续持有 Host 锁；接受前失败则拒绝，已提交的准备记录保留。
 */
export function startAcceptedPrompt<T extends { run: RunHandle | null }>(
  options: AcceptedPromptOptions<T>,
): Promise<T> {
  let receipt: T | null = null;
  let resolveAcceptance: (result: T) => void = () => undefined;
  let rejectAcceptance: (error: unknown) => void = () => undefined;
  const acceptance = new Promise<T>((resolve, reject) => {
    resolveAcceptance = resolve;
    rejectAcceptance = reject;
  });
  const operation = options.runExclusive(() =>
    options.operation.withPostExecution(async () => {
      await options.before?.();
      await options.prepare?.();
      await options.prompt((result) => {
        if (receipt) return;
        receipt = result;
        options.operation.publishReceipt();
        resolveAcceptance(result);
      });
    }, options.after),
  );
  void operation
    .then(
      () => {
        if (!receipt) rejectAcceptance(new Error("Pi did not accept the prompt."));
      },
      (error: unknown) => {
        // Host owns failures after the receipt has been published.
        if (!receipt) rejectAcceptance(error);
      },
    )
    .then(options.onSettled)
    .catch((error: unknown) => {
      log.error("Prompt settlement callback failed", {
        sessionId: options.sessionId,
        runId: receipt?.run?.id,
        stage: "settled_callback",
        errorCode: error instanceof ApiServiceError ? error.code : undefined,
        ...(error instanceof ZodError ? zodErrorLogFields(error) : {}),
      });
    });
  return acceptance;
}

interface SessionPromptOptions {
  readonly text: string;
  readonly images: ImageContent[];
  readonly quoted?: QuotedUserMessage | undefined;
  readonly quotes: UserQuoteBindings;
  readonly operation: HostOperation;
  readonly session: () => AgentSession;
  readonly isAborted: () => boolean;
  readonly runExclusive: (task: () => Promise<void>) => Promise<void>;
  readonly mcp: {
    readonly services: SessionHostOptions;
    readonly agentId: string;
    readonly needsRebuild: () => boolean;
    readonly rebuild: () => Promise<void>;
  };
  readonly prepare?: (() => Promise<void>) | undefined;
  readonly after: () => Promise<void>;
  readonly onSettled: () => void | Promise<void>;
  readonly observe: (listener: ((entry: SessionEntry) => void) | null) => void;
  readonly flushPrepared: () => void;
  readonly runHandle: () => RunHandle;
}

/** 完成分支准备后处理 /plan 并绑定引用；接受失败或执行结束时释放引用。 */
export function startSessionPrompt(options: SessionPromptOptions): Promise<RunAcceptance> {
  let cancelQuote: () => void = () => undefined;
  return startAcceptedPrompt<RunAcceptance>({
    sessionId: options.session().sessionId,
    operation: options.operation,
    runExclusive: options.runExclusive,
    before: async () => {
      const mcp = options.mcp;
      validateSlashMcp(options.text, mcp.services, mcp.agentId);
      if (mcp.needsRebuild()) await mcp.rebuild();
    },
    prepare: async () => {
      await options.prepare?.();
      if (isPlanInvocation(options.quoted?.body ?? options.text)) {
        writeSessionMode(options.session().sessionManager, "plan");
      }
      cancelQuote = options.quotes.add(options.text, options.quoted);
    },
    prompt: async (preflightResult) => {
      if (options.isAborted()) throw new Error("Prompt was stopped before acceptance.");
      options.observe((entry) => {
        if (entry.type === "message" && entry.message.role === "user")
          preflightResult({ disposition: "accepted", run: options.runHandle() });
      });
      try {
        await options.session().prompt(options.text, {
          ...(options.images.length > 0 ? { images: options.images } : {}),
          preflightResult: (disposition) => {
            if (options.isAborted()) throw new Error("Prompt was stopped before acceptance.");
            if (disposition !== "started") {
              options.flushPrepared();
              preflightResult({ disposition, run: null });
            }
          },
        });
      } finally {
        options.observe(null);
      }
    },
    after: options.after,
    onSettled: () => {
      cancelQuote();
      return options.onSettled();
    },
  }).catch((error: unknown) => {
    cancelQuote();
    throw error;
  });
}

export async function replaceLastUserMessage(
  session: AgentSession,
  entryId: string,
  text: string,
  loadImages: (ids: readonly string[]) => Promise<ImageContent[]>,
  startPrompt: (text: string, images: ImageContent[]) => Promise<RunAcceptance>,
  quoted?: QuotedUserMessage,
): Promise<RunAcceptance> {
  const replacement = prepareLastUserMessageReplacement(session, entryId);
  const images = [...replacement.images, ...(await loadImages(replacement.attachmentIds))];
  if (text.trim().length === 0 && images.length === 0) {
    throw new ApiServiceError("INVALID_REQUEST", "消息内容与图片附件不能同时为空。");
  }
  if (
    quoted &&
    !hasSessionInputContent({
      body: quoted.body,
      quotes: quoted.quotes,
      attachmentCount: images.length,
    })
  ) {
    throw new ApiServiceError("INVALID_REQUEST", "引用消息必须包含正文、至少一条批注或图片附件。");
  }
  return startPrompt(text, images);
}

/**
 * Validates the latest user message and preserves its images without mutating the current path.
 * The Host owns transactional deletion and replacement after asynchronous preflight.
 *
 * @param session - Idle Pi session whose canonical path is inspected.
 * @param entryId - User message Entry expected to be the path's latest user message.
 * @returns Original image material; no persisted or runtime navigation has occurred.
 * @throws {SessionMessageReplacementError} When the target is not currently editable.
 */
export function prepareLastUserMessageReplacement(
  session: AgentSession,
  entryId: string,
): MessageReplacementPreparation {
  const manager = session.sessionManager;
  const entry = sessionEntry(manager, entryId);
  let latestUserEntry: SessionEntry | undefined;
  for (const candidate of sessionBranch(manager))
    if (candidate.type === "message" && candidate.message.role === "user")
      latestUserEntry = candidate;
  if (
    !entry ||
    entry.type !== "message" ||
    entry.message.role !== "user" ||
    latestUserEntry?.id !== entryId
  ) {
    throw new SessionMessageReplacementError();
  }

  // Image replacement must start before the old intent and carry a fresh request snapshot.
  const parent = entry.parentId ? sessionEntry(manager, entry.parentId) : undefined;
  if (parent?.type === "custom" && parent.customType === IMAGE_REQUEST_INTENT)
    throw new ApiServiceError("INVALID_REQUEST", "图片请求替换必须提供新的图片请求快照。");

  const images: ImageContent[] =
    typeof entry.message.content === "string"
      ? []
      : entry.message.content.filter((block) => block.type === "image");
  return {
    images,
    attachmentIds:
      typeof entry.message.content === "string"
        ? []
        : entry.message.content.flatMap((block) => {
            const id = block.type === "text" ? attachmentIdFromText(block.text) : null;
            return id ? [id] : [];
          }),
  };
}

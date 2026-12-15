import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";

import {
  runAcceptanceSchema,
  compactSessionRequestSchema,
  continueSessionRequestSchema,
  continueSessionResponseSchema,
  createSessionRequestSchema,
  forkSessionRequestSchema,
  labelSessionEntryRequestSchema,
  promptSessionRequestSchema,
  queueSessionMessageRequestSchema,
  imageAcceptanceSchema,
  imageModelsResponseSchema,
  imageRequestResponseSchema,
  reorderSessionsRequestSchema,
  listSessionsResponseSchema,
  replaceSessionMessageRequestSchema,
  respondSessionUiRequestSchema,
  sessionEntriesResponseSchema,
  sessionRuntimeStatusResponseSchema,
  runtimeCursorSchema,
  sessionTreeResponseSchema,
  setSessionNameRequestSchema,
  setSessionModelRequestSchema,
  setSessionThinkingLevelRequestSchema,
  setSessionModeRequestSchema,
  updateSessionRequestSchema,
  compactUuidSchema,
  sessionPlanResponseSchema,
  sessionTaskGroupPageSchema,
  sessionTaskGroupResponseSchema,
  sessionPlanPageSchema,
  sessionPlanSchema,
  sessionPlanExecutionPageSchema,
  saveSessionPlanRequestSchema,
  executeSessionPlanRequestSchema,
  listSessionTracesResponseSchema,
  sessionTraceResponseSchema,
  traceContentSchema,
  traceIdSchema,
  spanIdSchema,
} from "@meerkat/protocol";

import { ApiServiceError } from "./errors.js";
import { readJsonBody } from "./read-json-body.js";
import { writeJson } from "./http-response.js";
import type { SessionService } from "../session/service.js";
import { handleSessionRuntimeRequest } from "./session-runtime-http.js";
import { writeEventStream } from "./event-stream-response.js";
import { encodeOverviewFrame } from "../session/runtime/session-overview-stream.js";

/** Handles Session CRUD, Pi operations, Snapshot/Tree/Entries and SSE. */
export async function handleSessionRequest(
  sessions: SessionService,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<boolean> {
  if (url.pathname === "/api/image-models" && request.method === "GET") {
    writeJson(
      response,
      200,
      imageModelsResponseSchema.parse({ models: sessions.images.imageModels() }),
    );
    return true;
  }
  if (url.pathname === "/api/sessions/overview-events" && request.method === "GET") {
    const after = runtimeCursorSchema
      .optional()
      .safeParse(url.searchParams.get("afterId") ?? undefined);
    if (!after.success) throw new ApiServiceError("EVENT_CURSOR_INVALID", "通知游标无效。");
    await writeEventStream(
      sessions.runtime.overview(after.data),
      request,
      response,
      encodeOverviewFrame,
    );
    return true;
  }
  if (url.pathname === "/api/sessions/runtime-status" && request.method === "GET") {
    writeJson(
      response,
      200,
      sessionRuntimeStatusResponseSchema.parse({
        activeSessionIds: sessions.list.listActiveSessionIds(),
      }),
    );
    return true;
  }
  if (url.pathname === "/api/sessions/notifications" && request.method === "GET") {
    const afterId = runtimeCursorSchema
      .optional()
      .parse(url.searchParams.get("afterId") ?? undefined);
    writeJson(response, 200, sessions.runtime.notifications(afterId));
    return true;
  }
  if (url.pathname === "/api/sessions/order" && request.method === "PATCH") {
    const parsed = reorderSessionsRequestSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) throw new ApiServiceError("INVALID_REQUEST", "会话排序格式无效。");
    writeJson(
      response,
      200,
      listSessionsResponseSchema.parse({ sessions: sessions.list.reorderSessions(parsed.data) }),
    );
    return true;
  }
  const match = /^\/api\/sessions(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(
    url.pathname,
  );
  if (!match) return false;
  const sessionId = match[1] ? decodeURIComponent(match[1]) : null;
  const action = match[2] ?? null;
  const subId = match[3] ? decodeURIComponent(match[3]) : null;
  const subAction = match[4] ?? null;

  if (!sessionId) {
    if (request.method === "GET") {
      writeJson(response, 200, { sessions: sessions.list.listSessions() });
      return true;
    }
    if (request.method === "POST") {
      const parsed = createSessionRequestSchema.parse(await readJsonBody(request));
      writeJson(response, 201, { session: await sessions.createSession(parsed) });
      return true;
    }
    return false;
  }

  if (!action) {
    if (request.method === "GET") {
      writeJson(response, 200, await sessions.getSession(sessionId));
      return true;
    }
    if (request.method === "PATCH") {
      const parsed = updateSessionRequestSchema.parse(await readJsonBody(request));
      writeJson(response, 200, { session: await sessions.updateSession(sessionId, parsed) });
      return true;
    }
    if (request.method === "DELETE") {
      await sessions.deleteSession(sessionId);
      response.writeHead(204).end();
      return true;
    }
    return false;
  }

  if (
    await handleSessionRuntimeRequest(sessions.runtime, request, response, url, {
      sessionId,
      action,
      subId,
      subAction,
    })
  )
    return true;

  if (action === "task-groups" && !subAction && request.method === "GET") {
    if (subId) {
      const groupId = compactUuidSchema.parse(subId);
      writeJson(
        response,
        200,
        sessionTaskGroupResponseSchema.parse({ taskGroup: sessions.tasks.get(sessionId, groupId) }),
      );
    } else {
      const cursor = z
        .string()
        .min(1)
        .max(2048)
        .optional()
        .parse(url.searchParams.get("cursor") ?? undefined);
      writeJson(
        response,
        200,
        sessionTaskGroupPageSchema.parse(sessions.tasks.page(sessionId, cursor)),
      );
    }
    return true;
  }

  if (action === "plans" && !subId && !subAction && request.method === "GET") {
    const cursor = z
      .string()
      .min(1)
      .max(2048)
      .optional()
      .parse(url.searchParams.get("cursor") ?? undefined);
    writeJson(response, 200, sessionPlanPageSchema.parse(sessions.plans.page(sessionId, cursor)));
    return true;
  }
  if (action === "plans" && subId) {
    const planId = compactUuidSchema.parse(subId);
    if (subAction === "execution-status" && request.method === "GET") {
      const revision = sessionPlanSchema.shape.revision.parse(url.searchParams.get("revision"));
      const cursor = z
        .string()
        .min(1)
        .max(2048)
        .optional()
        .parse(url.searchParams.get("cursor") ?? undefined);
      writeJson(
        response,
        200,
        sessionPlanExecutionPageSchema.parse(
          sessions.plans.executionStatus(sessionId, planId, revision, cursor),
        ),
      );
      return true;
    }
    if (!subAction && request.method === "GET") {
      writeJson(
        response,
        200,
        sessionPlanResponseSchema.parse({ plan: await sessions.plans.read(sessionId, planId) }),
      );
      return true;
    }
    if (!subAction && request.method === "PUT") {
      const value = saveSessionPlanRequestSchema.parse(await readJsonBody(request));
      writeJson(
        response,
        200,
        sessionPlanResponseSchema.parse({
          plan: await sessions.plans.save(sessionId, planId, value),
        }),
      );
      return true;
    }
    if (subAction === "execute" && request.method === "POST") {
      const value = executeSessionPlanRequestSchema.parse(await readJsonBody(request));
      writeJson(
        response,
        202,
        runAcceptanceSchema.parse(
          await sessions.plans.execute(sessionId, planId, value.expectedRevision),
        ),
      );
      return true;
    }
  }
  if (action === "entries" && request.method === "GET") {
    const result = sessionEntriesResponseSchema.parse(
      await sessions.entries(
        sessionId,
        url.searchParams.get("since") ?? undefined,
        url.searchParams.has("limit")
          ? z.coerce.number().int().min(1).max(256).parse(url.searchParams.get("limit"))
          : 100,
      ),
    );
    writeJson(response, 200, result);
    return true;
  }
  if (action === "image-requests" && subId && !subAction && request.method === "GET") {
    writeJson(
      response,
      200,
      imageRequestResponseSchema.parse({
        request: await sessions.images.imageRequest(sessionId, subId),
      }),
    );
    return true;
  }
  if (action === "history" && request.method === "GET") {
    writeJson(
      response,
      200,
      await sessions.history(
        sessionId,
        url.searchParams.get("before") ?? undefined,
        url.searchParams.get("leafId") ?? undefined,
      ),
    );
    return true;
  }
  if (action === "tree" && request.method === "GET") {
    writeJson(response, 200, sessionTreeResponseSchema.parse(await sessions.tree(sessionId)));
    return true;
  }
  if (action === "traces" && request.method === "GET") {
    writeJson(
      response,
      200,
      subId && subAction
        ? traceContentSchema.parse(
            await sessions.traceContent(
              sessionId,
              traceIdSchema.parse(subId),
              spanIdSchema.parse(subAction),
            ),
          )
        : subId
          ? sessionTraceResponseSchema.parse(
              await sessions.tracePage(
                sessionId,
                traceIdSchema.parse(subId),
                url.searchParams.get("cursor") ?? undefined,
              ),
            )
          : listSessionTracesResponseSchema.parse(
              await sessions.listTraces(sessionId, url.searchParams.get("cursor") ?? undefined),
            ),
    );
    return true;
  }
  if (action === "prompt" && request.method === "POST") {
    const parsed = promptSessionRequestSchema.parse(await readJsonBody(request));
    if (parsed.imageRequest) {
      writeJson(
        response,
        202,
        imageAcceptanceSchema.parse(
          await sessions.images.promptImages(
            sessionId,
            parsed.message,
            parsed.imageRequest,
            parsed.attachmentIds ?? [],
          ),
        ),
      );
      return true;
    }
    const acceptance = await sessions.prompt(
      sessionId,
      parsed.message,
      parsed.attachmentIds ?? [],
      parsed.quotedMessage,
    );
    writeJson(response, 202, runAcceptanceSchema.parse(acceptance));
    return true;
  }
  if (action === "continue" && request.method === "POST") {
    const parsed = continueSessionRequestSchema.parse(await readJsonBody(request));
    const result = await sessions.continueResponse(sessionId, parsed.entryId);
    writeJson(response, 202, continueSessionResponseSchema.parse(result));
    return true;
  }
  if (action === "mode" && !subId && request.method === "PUT") {
    const parsed = setSessionModeRequestSchema.parse(await readJsonBody(request));
    await sessions.setMode(sessionId, parsed.mode);
    response.writeHead(204).end();
    return true;
  }
  if (action === "replace" && request.method === "POST") {
    const parsed = replaceSessionMessageRequestSchema.parse(await readJsonBody(request));
    if (parsed.imageRequest) {
      writeJson(
        response,
        202,
        imageAcceptanceSchema.parse(
          await sessions.images.promptImages(sessionId, parsed.message, parsed.imageRequest),
        ),
      );
      return true;
    }
    writeJson(
      response,
      202,
      runAcceptanceSchema.parse(
        await sessions.replaceMessage(
          sessionId,
          parsed.entryId,
          parsed.message,
          parsed.quotedMessage,
        ),
      ),
    );
    return true;
  }
  if (action === "steer" && request.method === "POST") {
    const parsed = queueSessionMessageRequestSchema.parse(await readJsonBody(request));
    const acceptance = await sessions.steer(
      sessionId,
      parsed.message,
      parsed.attachmentIds ?? [],
      parsed.quotedMessage,
    );
    writeJson(response, 202, runAcceptanceSchema.parse(acceptance));
    return true;
  }
  if (action === "follow-up" && request.method === "POST") {
    const parsed = queueSessionMessageRequestSchema.parse(await readJsonBody(request));
    const acceptance = await sessions.followUp(
      sessionId,
      parsed.message,
      parsed.attachmentIds ?? [],
      parsed.quotedMessage,
    );
    writeJson(response, 202, runAcceptanceSchema.parse(acceptance));
    return true;
  }
  if (action === "queued-messages" && subId && !subAction && request.method === "DELETE") {
    sessions.deleteQueuedMessage(sessionId, compactUuidSchema.parse(subId));
    response.writeHead(204).end();
    return true;
  }
  if (action === "abort" && request.method === "POST") {
    await sessions.abort(sessionId);
    response.writeHead(204).end();
    return true;
  }
  if (action === "compact" && request.method === "POST") {
    const parsed = compactSessionRequestSchema.parse(await readJsonBody(request));
    await sessions.compact(sessionId, parsed.customInstructions);
    response.writeHead(204).end();
    return true;
  }
  if (action === "fork" && request.method === "POST") {
    const parsed = forkSessionRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 200, await sessions.fork(sessionId, parsed.entryId, parsed.position));
    return true;
  }
  if (action === "labels" && request.method === "POST") {
    const parsed = labelSessionEntryRequestSchema.parse(await readJsonBody(request));
    await sessions.setLabel(sessionId, parsed.targetId, parsed.label);
    response.writeHead(204).end();
    return true;
  }
  if (action === "name" && request.method === "PUT") {
    const parsed = setSessionNameRequestSchema.parse(await readJsonBody(request));
    await sessions.setName(sessionId, parsed.name);
    response.writeHead(204).end();
    return true;
  }
  if (action === "title-error" && request.method === "DELETE") {
    await sessions.clearTitleError(sessionId);
    response.writeHead(204).end();
    return true;
  }
  if (action === "model" && request.method === "PUT") {
    const parsed = setSessionModelRequestSchema.parse(await readJsonBody(request));
    await sessions.setModel(sessionId, parsed.providerId, parsed.modelId);
    response.writeHead(204).end();
    return true;
  }
  if (action === "thinking-level" && request.method === "PUT") {
    const parsed = setSessionThinkingLevelRequestSchema.parse(await readJsonBody(request));
    await sessions.setThinkingLevel(sessionId, parsed.level);
    response.writeHead(204).end();
    return true;
  }
  if (action === "ui" && subId && subAction === "respond" && request.method === "POST") {
    const parsed = respondSessionUiRequestSchema.parse(await readJsonBody(request));
    await sessions.respondToUi(sessionId, subId, parsed);
    response.writeHead(204).end();
    return true;
  }
  return false;
}

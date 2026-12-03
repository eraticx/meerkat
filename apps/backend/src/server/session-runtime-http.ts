import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import {
  listRunsResponseSchema,
  listToolInvocationsResponseSchema,
  runResponseSchema,
  runSnapshotSchema,
  runtimeEventPageSchema,
  toolApprovalDecisionSchema,
  toolApprovalResponseSchema,
  toolInvocationResponseSchema,
  runEntryPageSchema,
  runApprovalPageSchema,
  runDraftResponseSchema,
  sessionEntryChunkSchema,
  toolInvocationBatchSchema,
  toolInvocationIdsSchema,
  unfinishedToolInvocationPageSchema,
} from "@meerkat/protocol";
import type { SessionRuntimeService } from "../session/runtime/runtime-service.js";
import { readJsonBody } from "./read-json-body.js";
import { writeJson } from "./http-response.js";
import { writeEventStream } from "./event-stream-response.js";
import { encodeRuntimeStreamFrame } from "../session/runtime/runtime-replay-stream.js";
import { ApiServiceError } from "./errors.js";

interface RuntimeRoute {
  sessionId: string;
  action: string | null;
  subId: string | null;
  subAction: string | null;
}

/** Handles bounded runtime inspection and durable decisions through the durable runtime protocol. */
export async function handleSessionRuntimeRequest(
  runtime: SessionRuntimeService,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  route: RuntimeRoute,
): Promise<boolean> {
  const { sessionId, action, subId, subAction } = route;
  if (action === "compact" && subId === "cancel" && !subAction && request.method === "POST") {
    await runtime.cancelCompact(sessionId);
    response.writeHead(204).end();
    return true;
  }
  if (action === "entries" && subId && !subAction && request.method === "GET") {
    const offset = z.coerce
      .number()
      .int()
      .nonnegative()
      .safe()
      .parse(url.searchParams.get("offset") ?? "0");
    writeJson(
      response,
      200,
      sessionEntryChunkSchema.parse(runtime.entryChunk(sessionId, subId, offset)),
    );
    return true;
  }
  const runEvents = action === "runs" && subId !== null && subAction === "events";
  const sessionEvents = action === "events" && subId === null && subAction === null;
  if (
    (runEvents || sessionEvents) &&
    request.method === "GET" &&
    request.headers.accept?.includes("application/json")
  ) {
    const page = runtime.events({
      sessionId,
      ...(runEvents ? { runId: subId } : {}),
      after: url.searchParams.get(runEvents ? "afterSeq" : "afterId") ?? "0",
      limit: queryLimit(url, 256, 100),
    });
    writeJson(response, 200, runtimeEventPageSchema.parse(page));
    return true;
  }
  if ((runEvents || sessionEvents) && request.method === "GET") {
    const after = eventCursor(request, url, runEvents ? "afterSeq" : "afterId");
    const frames = runtime.stream({
      sessionId,
      ...(runEvents ? { runId: subId } : {}),
      ...(after === undefined ? {} : { after }),
    });
    response.setHeader("X-Meerkat-Runtime-Protocol", "runtime-v1");
    await writeEventStream(frames, request, response, (frame) =>
      encodeRuntimeStreamFrame(frame, runEvents),
    );
    return true;
  }
  if (action === "runs") {
    if (subId && request.method === "GET") {
      const cursor = url.searchParams.get("cursor") ?? undefined;
      if (subAction === "entries") {
        writeJson(
          response,
          200,
          runEntryPageSchema.parse(
            runtime.entries(
              sessionId,
              subId,
              url.searchParams.get("afterId") ?? undefined,
              queryLimit(url, 100, 20),
            ),
          ),
        );
        return true;
      }
      if (subAction === "tool-approvals") {
        writeJson(
          response,
          200,
          runApprovalPageSchema.parse(
            runtime.approvals(sessionId, subId, cursor, queryLimit(url, 100, 20)),
          ),
        );
        return true;
      }
      if (subAction === "draft") {
        writeJson(
          response,
          200,
          runDraftResponseSchema.parse({ draft: runtime.draft(sessionId, subId, cursor) }),
        );
        return true;
      }
    }
    if (!subId && !subAction && request.method === "GET") {
      writeJson(
        response,
        200,
        listRunsResponseSchema.parse(
          runtime.listRuns(
            sessionId,
            url.searchParams.get("cursor") ?? undefined,
            queryLimit(url, 100, 20),
          ),
        ),
      );
      return true;
    }
    if (subId && !subAction && request.method === "GET") {
      if (url.searchParams.get("view") === "summary") {
        writeJson(
          response,
          200,
          runResponseSchema.parse({ run: runtime.getRun(sessionId, subId) }),
        );
      } else {
        writeJson(response, 200, runSnapshotSchema.parse(runtime.runSnapshot(sessionId, subId)));
      }
      return true;
    }
    if (subId && subAction === "cancel" && request.method === "POST") {
      writeJson(
        response,
        200,
        runResponseSchema.parse({ run: await runtime.cancel(sessionId, subId) }),
      );
      return true;
    }
    if (subId && subAction === "tool-invocations" && request.method === "GET") {
      if (url.searchParams.get("view") === "unfinished") {
        writeJson(
          response,
          200,
          unfinishedToolInvocationPageSchema.parse(
            runtime.unfinishedInvocations(
              sessionId,
              subId,
              z
                .string()
                .max(256)
                .parse(url.searchParams.get("cursor") ?? ""),
              queryLimit(url, 100, 32),
            ),
          ),
        );
        return true;
      }
      const parent = url.searchParams.get("parentInvocationId");
      const cursor = url.searchParams.get("cursor");
      const input = {
        sessionId,
        runId: subId,
        ...(cursor === null ? {} : { cursor }),
        limit: queryLimit(url, 100, 20),
        ...(parent === null
          ? {}
          : {
              parentInvocationId:
                parent === "null" ? null : z.string().min(1).max(256).parse(parent),
            }),
      };
      writeJson(
        response,
        200,
        listToolInvocationsResponseSchema.parse(runtime.listInvocations(input)),
      );
      return true;
    }
  }
  if (action === "tool-invocations" && !subId && !subAction && request.method === "GET") {
    writeJson(
      response,
      200,
      toolInvocationBatchSchema.parse(
        runtime.invocationSummaries(
          sessionId,
          toolInvocationIdsSchema.parse(url.searchParams.getAll("id")),
        ),
      ),
    );
    return true;
  }
  if (action === "tool-invocations" && subId && !subAction && request.method === "GET") {
    writeJson(
      response,
      200,
      toolInvocationResponseSchema.parse({
        toolInvocation: runtime.invocationDetail(sessionId, subId),
      }),
    );
    return true;
  }
  if (
    action === "tool-approvals" &&
    subId &&
    subAction === "decision" &&
    request.method === "POST"
  ) {
    const decision = toolApprovalDecisionSchema.parse(await readJsonBody(request));
    writeJson(
      response,
      200,
      toolApprovalResponseSchema.parse({
        approval: runtime.decideApproval(sessionId, subId, decision),
      }),
    );
    return true;
  }
  return false;
}

function eventCursor(request: IncomingMessage, url: URL, name: string): string | undefined {
  const query = url.searchParams.get(name);
  const header = request.headers["last-event-id"];
  if (Array.isArray(header) || (query !== null && header !== undefined && query !== header))
    throw new ApiServiceError(
      name === "afterSeq" ? "RUN_CURSOR_INVALID" : "EVENT_CURSOR_INVALID",
      "事件游标存在冲突。",
    );
  return query ?? header;
}

function queryLimit(url: URL, maximum: number, fallback: number): number {
  const value = url.searchParams.get("limit");
  return value === null ? fallback : z.coerce.number().int().min(1).max(maximum).parse(value);
}

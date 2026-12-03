import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import {
  canvasExecutionPageSchema,
  canvasExecutionQuerySchema,
  canvasExecutionSchema,
  canvasLayoutSchema,
  canvasWorkflowSchema,
  canvasImagePageSchema,
  canvasImageQuerySchema,
  compactUuidSchema,
  saveCanvasDefinitionRequestSchema,
  saveCanvasLayoutRequestSchema,
  submitCanvasExecutionRequestSchema,
} from "@meerkat/protocol";
import type { VideoCanvasService } from "../video-canvas/service.js";
import { ApiServiceError } from "./errors.js";
import { readJsonBody } from "./read-json-body.js";
import { readBinaryBody } from "./read-binary-body.js";
import { writeJson } from "./http-response.js";
import { writeVideoContent } from "./video-content.js";

const applyRequestSchema = z
  .object({
    nodeId: compactUuidSchema,
    resultId: compactUuidSchema,
    expectedRevision: z.number().int().positive(),
  })
  .strict();

/** 仅处理画布域资源；输入经 protocol 校验，付费提交不随连接断开取消或重新发送。 */
export async function handleVideoCanvasRequest(
  service: VideoCanvasService,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<boolean> {
  const match = /^\/api\/projects\/([a-f0-9]{32})\/video-canvas(?:\/(.*))?$/.exec(url.pathname);
  if (!match) return false;
  const projectId = match[1] ?? "";
  const route = match[2] ?? "";
  const send = (value: unknown, status = 200) => {
    writeJson(response, status, value);
    return true;
  };
  const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const result = schema.safeParse(value);
    if (!result.success)
      throw new ApiServiceError(
        "INVALID_REQUEST",
        "画布请求格式或预算无效，请检查节点、引用和操作参数。",
      );
    return result.data;
  };
  if (route === "") {
    if (request.method === "GET")
      return send(canvasWorkflowSchema.parse(await service.workspace.read(projectId)));
    if (request.method === "POST")
      return send(canvasWorkflowSchema.parse(await service.workspace.open(projectId)), 201);
    if (request.method === "PUT") {
      const body = parse(saveCanvasDefinitionRequestSchema, await readJsonBody(request));
      return send(await service.workspace.save(projectId, body.expectedRevision, body.definition));
    }
  }
  if (route === "layout") {
    if (request.method === "GET")
      return send(canvasLayoutSchema.parse(await service.workspace.layout(projectId)));
    if (request.method === "PUT") {
      const body = parse(saveCanvasLayoutRequestSchema, await readJsonBody(request));
      return send(
        await service.workspace.saveLayout(projectId, body.expectedRevision, body.layout),
      );
    }
  }
  if (route === "apply-prompt" && request.method === "POST") {
    const body = parse(applyRequestSchema, await readJsonBody(request));
    return send(
      await service.workspace.applyPrompt(
        projectId,
        body.nodeId,
        body.resultId,
        body.expectedRevision,
      ),
    );
  }
  if (route === "executions") {
    if (request.method === "GET")
      return send(
        canvasExecutionPageSchema.parse(
          await service.workspace.history(
            projectId,
            parse(canvasExecutionQuerySchema, Object.fromEntries(url.searchParams)),
          ),
        ),
      );
    if (request.method === "POST")
      return send(
        canvasExecutionSchema.parse(
          await service.executions.submit(
            projectId,
            parse(submitCanvasExecutionRequestSchema, await readJsonBody(request)),
          ),
        ),
        202,
      );
  }
  const executionRoute = /^executions\/([a-f0-9]{32})(?:\/(cancel|close))?$/.exec(route);
  if (executionRoute) {
    const executionId = executionRoute[1] ?? "";
    if (!executionRoute[2] && request.method === "GET")
      return send(await service.workspace.execution(projectId, executionId));
    if (executionRoute[2] && request.method === "POST")
      return send(
        await service.executions.closeObservation(
          projectId,
          executionId,
          executionRoute[2] === "cancel",
        ),
      );
  }
  if (route === "assets" && request.method === "GET")
    return send(
      canvasImagePageSchema.parse(
        await service.workspace.imagePage(
          projectId,
          parse(canvasImageQuerySchema, Object.fromEntries(url.searchParams)),
        ),
      ),
    );
  if (route === "assets" && request.method === "POST") {
    const query = parse(
      z
        .object({
          nodeId: compactUuidSchema,
          expectedRevision: z.coerce.number().int().positive(),
          fileName: z.string().min(1).max(255),
        })
        .strict(),
      Object.fromEntries(url.searchParams),
    );
    const data = await readBinaryBody(request, 24 * 1024 * 1024);
    return send(
      await service.workspace.importImage(
        projectId,
        query.nodeId,
        query.expectedRevision,
        query.fileName,
        request.headers["content-type"]?.split(";")[0] ?? "",
        data,
      ),
      201,
    );
  }
  const assetRoute = /^assets\/([a-f0-9]{32})$/.exec(route);
  if (assetRoute && request.method === "GET") {
    const asset = await service.workspace.asset(projectId, assetRoute[1] ?? "");
    if (url.searchParams.get("download") === "1") {
      const fileName = encodeURIComponent(asset.fileName.replace(/\p{Surrogate}/gu, "�")).replace(
        /['()*]/gu,
        (character) => `%${character.charCodeAt(0).toString(16)}`,
      );
      response.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${fileName}`);
    }
    if (asset.mediaType === "video/mp4") {
      writeVideoContent(response, asset.data, request.headers.range);
      return true;
    }
    response.writeHead(200, {
      "Content-Type": asset.mediaType,
      "Content-Length": asset.data.length,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(asset.data);
    return true;
  }
  throw new ApiServiceError("INVALID_REQUEST", "不支持的画布资源或操作。");
}

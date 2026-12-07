import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { ZodError } from "zod";

import type { AttachmentService } from "../attachment/service.js";
import type { AgentService } from "../agent/service.js";
import { getLogger } from "../logging.js";
import type { ModelProviderService } from "../model/configure.js";
import type { McpServerService } from "../mcp/configure.js";
import type { PersonalizationService } from "../personalization/service.js";
import type { CommandPermissionService } from "../permission/command-service.js";
import type { ProjectService } from "../project/service.js";
import type { SlashCommandService } from "../slash/service.js";
import { handleAgentRequest } from "./agent-http.js";
import { handleCommandPermissionRequest } from "./command-permission-http.js";
import { ApiServiceError } from "./errors.js";
import { mapHttpError, writeError, writeJson } from "./http-response.js";
import { handleModelProviderRequest } from "./model-provider-http.js";
import { handleCanvasModelRequest } from "./canvas-model-http.js";
import { handleVideoCanvasRequest } from "./video-canvas-http.js";
import type { VideoCanvasService } from "../video-canvas/service.js";
import { handleMcpServerRequest } from "./mcp-server-http.js";
import { handlePersonalizationRequest } from "./personalization-http.js";
import { isAuthorizedBackendRequest } from "./session-auth.js";
import { handleSlashCommandRequest } from "./slash-command-http.js";
import { handleWorkspaceRequest } from "./workspace-http.js";
import { handleSessionCompactionSettingsRequest } from "./session-compaction-http.js";
import { handleSessionRequest } from "./session-http.js";
import type { SessionCompactionSettingsService } from "../session/compaction-settings.js";
import type { SessionService } from "../session/service.js";
import { writeVideoContent } from "./video-content.js";

export const DEFAULT_BACKEND_HOST = "127.0.0.1";
/** Default production loopback port when no environment-specific value is supplied. */
export const DEFAULT_BACKEND_PORT = 16_769;

const log = getLogger("http");
const ALLOWED_ORIGINS = new Set([
  "http://localhost:16760",
  "http://127.0.0.1:16760",
  "tauri://localhost",
  "http://tauri.localhost",
]);

/**
 * Creates the loopback HTTP server used by the desktop development client.
 *
 * @param sessions - Pi Session coordinator; no persistence details enter the transport.
 * @param agentService - Persisted Agent configuration coordinator.
 * @param personalizationService - Environment-wide AGENTS.md coordinator.
 * @param compactionSettingsService - Persisted global automatic-compaction coordinator.
 * @param modelProviderService - Persisted model-provider configuration coordinator.
 * @param mcpServerService - Persisted MCP server configuration coordinator.
 * @param commandPermissionService - Persisted global command-prefix coordinator.
 * @param slashCommandService - Slash catalog and Session capability coordinator.
 * @param projectService - Registered local-project coordinator.
 * @param attachmentService - Uploaded image coordinator.
 * @param sessionToken - Optional desktop-owned token enforced on every non-preflight request.
 * @param videoCanvas - 项目图片画布、独立操作与历史协调器，不创建聊天 Session。
 * @returns An unbound Node HTTP server.
 */
export function createMeerkatHttpServer(
  sessions: SessionService,
  agentService: AgentService,
  personalizationService: PersonalizationService,
  compactionSettingsService: SessionCompactionSettingsService,
  modelProviderService: ModelProviderService,
  mcpServerService: McpServerService,
  commandPermissionService: CommandPermissionService,
  slashCommandService: SlashCommandService,
  projectService: ProjectService,
  attachmentService: AttachmentService,
  sessionToken: string | null,
  videoCanvas: VideoCanvasService,
): Server {
  return createServer((request, response) => {
    void handleRequest(
      sessions,
      agentService,
      personalizationService,
      compactionSettingsService,
      modelProviderService,
      mcpServerService,
      commandPermissionService,
      slashCommandService,
      projectService,
      attachmentService,
      sessionToken,
      videoCanvas,
      request,
      response,
    );
  });
}

/**
 * Parses the optional Backend port override.
 *
 * @param value - Decimal port from `MEERKAT_BACKEND_PORT`.
 * @param defaultPort - Environment-specific port used when no override is present.
 * @returns A valid TCP port, defaulting to `defaultPort` when absent; zero requests a random port.
 * @throws When the value is not an integer between 0 and 65535.
 */
export function resolveBackendPort(
  value: string | undefined,
  defaultPort: number = DEFAULT_BACKEND_PORT,
): number {
  if (!value) {
    return defaultPort;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("MEERKAT_BACKEND_PORT must be an integer between 0 and 65535.");
  }
  return port;
}

async function handleRequest(
  sessions: SessionService,
  agentService: AgentService,
  personalizationService: PersonalizationService,
  compactionSettingsService: SessionCompactionSettingsService,
  modelProviderService: ModelProviderService,
  mcpServerService: McpServerService,
  commandPermissionService: CommandPermissionService,
  slashCommandService: SlashCommandService,
  projectService: ProjectService,
  attachmentService: AttachmentService,
  sessionToken: string | null,
  videoCanvas: VideoCanvasService,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  let operation = "request_setup";
  try {
    if (!applyCors(request, response)) {
      writeError(response, 403, {
        code: "INVALID_REQUEST",
        message: "请求来源不受允许。",
      });
      return;
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }

    const url = new URL(request.url ?? "/", "http://localhost");
    operation = "authorize_request";
    if (!isAuthorizedBackendRequest(request, url, sessionToken)) {
      writeError(response, 401, {
        code: "INVALID_REQUEST",
        message: "Backend 会话凭证无效。",
      });
      return;
    }
    operation = "video_canvas";
    if (await handleVideoCanvasRequest(videoCanvas, request, response, url)) return;
    operation = "agent";
    const agentResult = await handleAgentRequest(agentService, request, url);
    if (agentResult) {
      if (agentResult.status === 204) response.writeHead(204).end();
      else writeJson(response, agentResult.status, agentResult.body);
      return;
    }
    operation = "session";
    if (await handleSessionRequest(sessions, request, response, url)) {
      return;
    }
    operation = "session_compaction_settings";
    const compactionSettingsResult = await handleSessionCompactionSettingsRequest(
      compactionSettingsService,
      request,
      url,
    );
    if (compactionSettingsResult) {
      writeJson(response, compactionSettingsResult.status, compactionSettingsResult.body);
      return;
    }
    operation = "personalization";
    const personalizationResult = await handlePersonalizationRequest(
      personalizationService,
      request,
      url,
    );
    if (personalizationResult) {
      writeJson(response, personalizationResult.status, personalizationResult.body);
      return;
    }
    operation = "workspace";
    const workspaceResult = await handleWorkspaceRequest(
      projectService,
      sessions,
      attachmentService,
      modelProviderService,
      request,
      url,
    );
    if (workspaceResult) {
      if (workspaceResult.status === 204) {
        response.writeHead(204).end();
      } else if ("content" in workspaceResult) {
        if (workspaceResult.mediaType === "video/mp4") {
          writeVideoContent(response, workspaceResult.content, request.headers.range);
          return;
        }
        response.writeHead(200, {
          "Cache-Control": "private, max-age=31536000, immutable",
          "Content-Length": workspaceResult.content.byteLength,
          "Content-Type": workspaceResult.mediaType,
          "X-Content-Type-Options": "nosniff",
        });
        response.end(workspaceResult.content);
      } else {
        writeJson(response, workspaceResult.status, workspaceResult.body);
      }
      return;
    }
    operation = "canvas_model";
    const canvasModelResult = handleCanvasModelRequest(modelProviderService, request, url);
    if (canvasModelResult) {
      writeJson(response, canvasModelResult.status, canvasModelResult.body);
      return;
    }
    operation = "model_provider";
    const modelProviderResult = await handleModelProviderRequest(
      modelProviderService,
      request,
      url,
    );
    if (modelProviderResult) {
      if (modelProviderResult.status === 204) {
        response.writeHead(204).end();
        return;
      }
      writeJson(response, modelProviderResult.status, modelProviderResult.body);
      return;
    }
    operation = "mcp_server";
    const mcpServerResult = await handleMcpServerRequest(mcpServerService, request, url);
    if (mcpServerResult) {
      if (mcpServerResult.status === 204) {
        response.writeHead(204).end();
      } else {
        writeJson(response, mcpServerResult.status, mcpServerResult.body);
      }
      return;
    }
    operation = "command_permission";
    const commandPermissionResult = await handleCommandPermissionRequest(
      commandPermissionService,
      request,
      url,
    );
    if (commandPermissionResult) {
      if (commandPermissionResult.status === 204) {
        response.writeHead(204).end();
      } else {
        writeJson(response, commandPermissionResult.status, commandPermissionResult.body);
      }
      return;
    }
    operation = "slash_command";
    const slashCommandResult = await handleSlashCommandRequest(
      slashCommandService,
      projectService,
      request,
      url,
    );
    if (slashCommandResult) {
      writeJson(response, slashCommandResult.status, slashCommandResult.body);
      return;
    }
    operation = "unmatched";
    writeError(response, 404, { code: "INVALID_REQUEST", message: "接口不存在。" });
  } catch (error) {
    const mapped = mapHttpError(error);
    // 原执行存在性查询允许 404，避免重复轮询淹没实际的提交错误。
    if (
      request.method !== "GET" ||
      !(error instanceof ApiServiceError) ||
      error.code !== "CANVAS_EXECUTION_NOT_FOUND"
    ) {
      const issues = error instanceof ZodError ? error.issues : undefined;
      const record = mapped.status >= 500 ? log.error : log.warn;
      record("HTTP request failed", {
        operation,
        method: request.method,
        status: mapped.status,
        responseStarted: response.headersSent,
        apiCode: mapped.error.code,
        issueCount: issues?.length,
        issueCodes: issues?.slice(0, 8).map(({ code }) => code),
      });
    }
    if (response.headersSent) {
      response.destroy();
      return;
    }

    writeError(response, mapped.status, mapped.error);
  }
}

function applyCors(request: IncomingMessage, response: ServerResponse): boolean {
  const origin = request.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return false;
  }
  if (origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("Access-Control-Allow-Headers", "authorization, content-type, range");
  response.setHeader("Access-Control-Expose-Headers", "X-Meerkat-Runtime-Protocol");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  return true;
}

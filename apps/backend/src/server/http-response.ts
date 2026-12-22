import type { ServerResponse } from "node:http";

import { apiErrorResponseSchema, type ApiError, type ApiErrorCode } from "@meerkat/protocol";
import { ToolExecutionValidationError } from "@meerkat/tool-execution";

import { InvalidProjectPathError, ProjectNotFoundError } from "../project/service.js";
import { ApiServiceError } from "./errors.js";
import { SlashCommandError } from "../slash/service.js";
import {
  SessionBusyError,
  SessionContinuationInvalidError,
  SessionEntryCursorInvalidError,
  SessionMessageReplacementError,
  SessionModelNotFoundError,
  SessionNotFoundError,
  SessionOrderConflictError,
  SessionUiRequestExpiredError,
} from "../session/errors.js";

/**
 * Writes one JSON response with the backend's standard content headers.
 *
 * @param response - Pending Node.js HTTP response.
 * @param status - HTTP status code to send.
 * @param value - JSON-serializable response value.
 */
export function writeJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(`${JSON.stringify(value)}\n`);
}

/**
 * Validates and writes one public API error response.
 *
 * @param response - Pending Node.js HTTP response.
 * @param status - HTTP status code selected by the caller.
 * @param error - Stable public error code and safe message.
 */
export function writeError(response: ServerResponse, status: number, error: ApiError): void {
  writeJson(response, status, apiErrorResponseSchema.parse({ error }));
}

/**
 * Maps a caught failure once for both the HTTP response and its diagnostic status/code.
 * @param error - Unknown failure raised while handling the request.
 * @returns The existing public-safe API error and its response status.
 */
export function mapHttpError(error: unknown): { status: number; error: ApiError } {
  const apiError = toApiError(error);
  return { status: statusForError(apiError.code), error: apiError };
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ProjectNotFoundError)
    return { code: "PROJECT_NOT_FOUND", message: "项目不存在或已被删除。" };
  if (error instanceof InvalidProjectPathError)
    return { code: "INVALID_REQUEST", message: "项目目录不可用，请重新关联目录。" };
  if (error instanceof ApiServiceError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof SlashCommandError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof ToolExecutionValidationError) {
    return { code: "INVALID_REQUEST", message: error.message };
  }
  if (error instanceof SessionNotFoundError) {
    return { code: "SESSION_NOT_FOUND", message: "会话不存在或已被删除。" };
  }
  if (error instanceof SessionOrderConflictError) {
    return { code: "INVALID_REQUEST", message: "会话列表已变化，请刷新后重试排序。" };
  }
  if (error instanceof SessionBusyError) {
    return { code: "SESSION_BUSY", message: "会话正在执行其他操作。" };
  }
  if (error instanceof SessionContinuationInvalidError) {
    return { code: "SESSION_CONTINUATION_INVALID", message: "回复已变化或无法继续，请刷新会话。" };
  }
  if (error instanceof SessionEntryCursorInvalidError) {
    return { code: "SESSION_ENTRY_CURSOR_INVALID", message: "Entry 游标已失效，请重新加载会话。" };
  }
  if (error instanceof SessionMessageReplacementError) {
    return { code: "INVALID_REQUEST", message: "只能编辑当前分支最后一条用户消息。" };
  }
  if (error instanceof SessionModelNotFoundError) {
    return { code: "MODEL_NOT_FOUND", message: "模型不存在、未启用或配置无效。" };
  }
  if (error instanceof SessionUiRequestExpiredError) {
    return { code: "SESSION_UI_REQUEST_EXPIRED", message: "交互请求已结束或失效。" };
  }
  return { code: "INTERNAL_ERROR", message: "Backend 处理请求时发生错误。" };
}

function statusForError(code: ApiErrorCode): number {
  switch (code) {
    case "INVALID_REQUEST":
    case "RUN_CURSOR_INVALID":
    case "EVENT_CURSOR_INVALID":
    case "TASK_GROUP_CURSOR_INVALID":
      return 400;
    case "IMAGE_REQUEST_NOT_FOUND":
    case "RUN_NOT_FOUND":
    case "TOOL_INVOCATION_NOT_FOUND":
    case "TOOL_APPROVAL_NOT_FOUND":
      return 404;
    case "IMAGE_REQUEST_RECEIVING":
    case "STORAGE_BACKPRESSURE":
    case "IMAGE_REQUEST_NOT_ACCEPTED":
      return 503;
    case "CANVAS_CONFLICT":
    case "CANVAS_BUSY":
    case "CANVAS_EXECUTION_CONFLICT":
    case "CANVAS_SCHEMA_OUTDATED":
    case "IMAGE_REQUEST_CONFLICT":
    case "TOOL_APPROVAL_CONFLICT":
    case "TOOL_CALL_CONFLICT":
    case "IMAGE_REQUEST_INCONSISTENT":
      return 409;
    case "MCP_SERVER_NOT_FOUND":
    case "MCP_OAUTH_ATTEMPT_NOT_FOUND":
    case "SKILL_NOT_FOUND":
      return 404;
    case "MCP_CONNECTION_FAILED":
      return 502;
    case "MCP_OAUTH_CONFLICT":
      return 409;
    case "MCP_OAUTH_STORAGE_UNAVAILABLE":
      return 503;
    case "MODEL_PROVIDER_NOT_FOUND":
      return 404;
    case "CANVAS_NOT_FOUND":
    case "CANVAS_EXECUTION_NOT_FOUND":
    case "MODEL_NOT_FOUND":
    case "PROJECT_NOT_FOUND":
    case "PROJECT_FILE_NOT_FOUND":
    case "ATTACHMENT_NOT_FOUND":
      return 404;
    case "TASK_GROUP_NOT_FOUND":
    case "SESSION_PLAN_NOT_FOUND":
    case "SESSION_NOT_FOUND":
    case "SESSION_ENTRY_NOT_FOUND":
    case "SESSION_UI_REQUEST_EXPIRED":
      return 404;
    case "TASK_GROUP_CONFLICT":
    case "SESSION_PLAN_CONFLICT":
    case "SESSION_BUSY":
    case "SESSION_CONTINUATION_INVALID":
    case "SESSION_ENTRY_CURSOR_INVALID":
      return 409;
    case "PERMISSION_RULE_NOT_FOUND":
      return 404;
    case "MODEL_REQUEST_FAILED":
      return 502;
    case "INTERNAL_ERROR":
    case "STORAGE_CONSISTENCY_ERROR":
      return 500;
  }
}

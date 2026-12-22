import { z } from "zod";

export const apiErrorCodeSchema = z.enum([
  "INVALID_REQUEST",
  "CANVAS_CONFLICT",
  "CANVAS_BUSY",
  "CANVAS_NOT_FOUND",
  "CANVAS_EXECUTION_NOT_FOUND",
  "CANVAS_EXECUTION_CONFLICT",
  "CANVAS_SCHEMA_OUTDATED",
  "IMAGE_REQUEST_NOT_FOUND",
  "IMAGE_REQUEST_RECEIVING",
  "IMAGE_REQUEST_NOT_ACCEPTED",
  "IMAGE_REQUEST_CONFLICT",
  "IMAGE_REQUEST_INCONSISTENT",
  "MCP_SERVER_NOT_FOUND",
  "MCP_CONNECTION_FAILED",
  "MCP_OAUTH_ATTEMPT_NOT_FOUND",
  "MCP_OAUTH_CONFLICT",
  "MCP_OAUTH_STORAGE_UNAVAILABLE",
  "SKILL_NOT_FOUND",
  "MODEL_PROVIDER_NOT_FOUND",
  "MODEL_NOT_FOUND",
  "PROJECT_NOT_FOUND",
  "PROJECT_FILE_NOT_FOUND",
  "ATTACHMENT_NOT_FOUND",
  "SESSION_NOT_FOUND",
  "SESSION_PLAN_NOT_FOUND",
  "SESSION_PLAN_CONFLICT",
  "TASK_GROUP_NOT_FOUND",
  "TASK_GROUP_CONFLICT",
  "TASK_GROUP_CURSOR_INVALID",
  "SESSION_BUSY",
  "SESSION_CONTINUATION_INVALID",
  "SESSION_ENTRY_CURSOR_INVALID",
  "SESSION_ENTRY_NOT_FOUND",
  "SESSION_UI_REQUEST_EXPIRED",
  "RUN_NOT_FOUND",
  "TOOL_INVOCATION_NOT_FOUND",
  "TOOL_APPROVAL_NOT_FOUND",
  "TOOL_APPROVAL_CONFLICT",
  "TOOL_CALL_CONFLICT",
  "RUN_CURSOR_INVALID",
  "EVENT_CURSOR_INVALID",
  "STORAGE_CONSISTENCY_ERROR",
  "STORAGE_BACKPRESSURE",
  "PERMISSION_RULE_NOT_FOUND",
  "MODEL_REQUEST_FAILED",
  "INTERNAL_ERROR",
]);

export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

/** Public error payload; details from model providers are intentionally excluded. */
export const apiErrorSchema = z
  .object({
    code: apiErrorCodeSchema,
    message: z.string().min(1),
  })
  .strict();

export type ApiError = z.infer<typeof apiErrorSchema>;

/** Non-streaming error response returned before an NDJSON chat stream starts. */
export const apiErrorResponseSchema = z
  .object({
    error: apiErrorSchema,
  })
  .strict();

export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;

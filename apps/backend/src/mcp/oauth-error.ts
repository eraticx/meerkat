import { McpHttpError, McpOAuthFlowError } from "@meerkat/mcp-client";
import type { McpOAuthStatus } from "@meerkat/protocol";

/** Diagnostic outcomes that can be reported separately from an MCP connection failure. */
export type McpOAuthDiagnostic = Extract<
  McpOAuthStatus,
  { state: "required" | "unsupported" | "storage-unavailable" }
>;

/** A credential vault failure is distinct from a confirmed missing item. Never include native details. */
export class McpCredentialUnavailableError extends Error {
  public constructor() {
    super("MCP 系统凭证库不可用，请恢复访问后重试。");
  }
}

/** Public-safe control failure, e.g. stale attempts or unavailable storage. */
export class McpOAuthOperationError extends Error {
  public constructor(
    public readonly kind: "not-found" | "conflict" | "storage-unavailable",
    message: string,
  ) {
    super(message);
  }
}

/** A validated OAuth action rather than a generic MCP connection failure. */
export class McpOAuthDiagnosticError extends McpHttpError {
  public constructor(
    public readonly oauth: McpOAuthDiagnostic,
    httpStatus: number | null,
  ) {
    super(httpStatus ?? 0, diagnosticMessage(oauth));
  }
}

/** Returns a fixed UI-safe message, never a raw exception or remote OAuth response. */
export function describeMcpOAuthFailure(error: unknown): string {
  return error instanceof McpOAuthFlowError ||
    error instanceof McpOAuthOperationError ||
    error instanceof McpCredentialUnavailableError
    ? error.message
    : "MCP OAuth 授权未完成，请重试。";
}

function diagnosticMessage(oauth: McpOAuthDiagnostic): string {
  switch (oauth.state) {
    case "required":
      return oauth.reauthorize ? "需要重新完成 OAuth 授权。" : "需要完成 OAuth 授权。";
    case "unsupported":
      return "授权服务器不支持 Meerkat 的动态客户端注册或 PKCE。";
    case "storage-unavailable":
      return "MCP 系统凭证库不可用，请恢复访问后重试。";
  }
}

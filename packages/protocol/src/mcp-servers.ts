import { z } from "zod";

import { shortHexIdSchema } from "./uuid.js";

const namedEnabledShape = {
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
};

/** Public-safe runtime state for one on-demand MCP connection. */
export const mcpConnectionStatusSchema = z
  .object({
    state: z.enum(["disconnected", "connecting", "connected", "failed"]),
    toolCount: z.number().int().nonnegative().nullable(),
    httpStatus: z.number().int().min(100).max(599).nullable(),
    error: z.string().max(300).nullable(),
  })
  .strict();

export type McpConnectionStatus = z.infer<typeof mcpConnectionStatusSchema>;

/** Browser authorization state independent of MCP transport or tool discovery success. */
export const mcpOAuthStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }).strict(),
  z.object({ state: z.literal("required"), reauthorize: z.boolean() }).strict(),
  z.object({ state: z.literal("unsupported") }).strict(),
  z.object({ state: z.literal("storage-unavailable"), temporaryAllowed: z.boolean() }).strict(),
  z.object({ state: z.literal("authorized"), mode: z.enum(["persistent", "temporary"]) }).strict(),
]);

export type McpOAuthStatus = z.infer<typeof mcpOAuthStatusSchema>;

/** 配置 MCP 服务的 16 位小写十六进制 ID。 */
export const mcpServerIdSchema = shortHexIdSchema;

const environmentVariableNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, {
    message: "Environment variable names must use portable shell identifier syntax",
  });

const environmentVariablesSchema = z
  .record(environmentVariableNameSchema, z.string().max(10_000))
  .refine((environment) => Object.keys(environment).length <= 100, {
    message: "At most 100 environment variables are allowed",
  });

const httpHeaderNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, "Must be a valid HTTP header name");

const httpHeadersSchema = z
  .record(
    httpHeaderNameSchema,
    z
      .string()
      .max(10_000)
      .refine((value) => !/[\r\n]/.test(value), {
        message: "HTTP header values cannot contain line breaks",
      }),
  )
  .refine((headers) => Object.keys(headers).length <= 100, {
    message: "At most 100 HTTP headers are allowed",
  })
  .refine(hasUniqueCaseInsensitiveKeys, {
    message: "HTTP header names must be unique ignoring case",
  });

const streamableHttpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2_048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  }, "Must be an HTTP(S) URL without embedded credentials");

const stdioMcpServerConfigurationSchema = z
  .object({
    ...namedEnabledShape,
    transport: z.literal("stdio"),
    command: z.string().trim().min(1).max(2_048),
    args: z.array(z.string().max(8_192)).max(200),
    env: environmentVariablesSchema,
  })
  .strict();

const streamableHttpMcpServerConfigurationSchema = z
  .object({
    ...namedEnabledShape,
    transport: z.literal("streamable-http"),
    url: streamableHttpUrlSchema,
    headers: httpHeadersSchema,
  })
  .strict();

/** Persisted declaration for one STDIO or Streamable HTTP MCP server. */
export const mcpServerConfigurationSchema = z.discriminatedUnion("transport", [
  stdioMcpServerConfigurationSchema,
  streamableHttpMcpServerConfigurationSchema,
]);

export type McpServerConfiguration = z.infer<typeof mcpServerConfigurationSchema>;

const stdioMcpServerSchema = z
  .object({
    id: mcpServerIdSchema,
    ...namedEnabledShape,
    transport: z.literal("stdio"),
    command: z.string().trim().min(1).max(2_048),
    argumentCount: z.number().int().min(0).max(200),
    environmentVariableCount: z.number().int().min(0).max(100),
    connection: mcpConnectionStatusSchema,
  })
  .strict();

const streamableHttpMcpServerSchema = z
  .object({
    id: mcpServerIdSchema,
    ...namedEnabledShape,
    transport: z.literal("streamable-http"),
    url: streamableHttpUrlSchema,
    headerCount: z.number().int().min(0).max(100),
    connection: mcpConnectionStatusSchema,
    /** Null when the transport is not eligible for OAuth, such as a static Authorization header. */
    oauth: mcpOAuthStatusSchema.nullable(),
  })
  .strict();

/** Non-sensitive MCP server values returned in collection responses. */
export const mcpServerSchema = z.discriminatedUnion("transport", [
  stdioMcpServerSchema,
  streamableHttpMcpServerSchema,
]);

export type McpServer = z.infer<typeof mcpServerSchema>;

/** Sensitive MCP server values loaded only for an explicit edit request. */
export const mcpServerDetailSchema = z.discriminatedUnion("transport", [
  stdioMcpServerConfigurationSchema.extend({ id: mcpServerIdSchema }),
  streamableHttpMcpServerConfigurationSchema.extend({ id: mcpServerIdSchema }),
]);

export type McpServerDetail = z.infer<typeof mcpServerDetailSchema>;

/** Request body for adding one STDIO or Streamable HTTP MCP server. */
export const createMcpServerRequestSchema = mcpServerConfigurationSchema;

export type CreateMcpServerRequest = z.infer<typeof createMcpServerRequestSchema>;

/** Request body for replacing one MCP server declaration, including its transport. */
export const updateMcpServerRequestSchema = mcpServerConfigurationSchema;

export type UpdateMcpServerRequest = z.infer<typeof updateMcpServerRequestSchema>;

export const listMcpServersResponseSchema = z
  .object({ servers: z.array(mcpServerSchema) })
  .strict();

export type ListMcpServersResponse = z.infer<typeof listMcpServersResponseSchema>;

export const getMcpServerResponseSchema = z.object({ server: mcpServerDetailSchema }).strict();

export type GetMcpServerResponse = z.infer<typeof getMcpServerResponseSchema>;

export const mcpServerResponseSchema = z.object({ server: mcpServerSchema }).strict();

export type McpServerResponse = z.infer<typeof mcpServerResponseSchema>;

/** Tool discovery result or a verified authorization diagnostic that the caller can act on. */
export const testMcpServerResponseSchema = z.union([
  z.object({ toolCount: z.number().int().positive() }).strict(),
  z.object({ oauth: mcpOAuthStatusSchema }).strict(),
]);

export type TestMcpServerResponse = z.infer<typeof testMcpServerResponseSchema>;

/** Explicitly chooses whether the grant may survive the Backend process. */
export const mcpOAuthStartRequestSchema = z
  .object({ mode: z.enum(["persistent", "temporary"]) })
  .strict();
export type McpOAuthMode = z.infer<typeof mcpOAuthStartRequestSchema>["mode"];

export const mcpOAuthAttemptIdSchema = shortHexIdSchema;

/** The authorization URL is returned only when starting an attempt, never by status reads. */
export const mcpOAuthStartResponseSchema = z
  .object({
    attemptId: mcpOAuthAttemptIdSchema,
    authorizationUrl: streamableHttpUrlSchema.nullable(),
  })
  .strict();
export type McpOAuthStartResponse = z.infer<typeof mcpOAuthStartResponseSchema>;

/** Status of a one-shot browser authorization attempt, without remote response data. */
export const mcpOAuthAttemptStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("waiting") }).strict(),
  z.object({ state: z.literal("saving") }).strict(),
  z.object({ state: z.literal("authorized") }).strict(),
  z.object({ state: z.literal("cancelled") }).strict(),
  z.object({ state: z.literal("expired") }).strict(),
  z.object({ state: z.literal("failed"), message: z.string().min(1).max(300) }).strict(),
]);
export type McpOAuthAttemptStatus = z.infer<typeof mcpOAuthAttemptStatusSchema>;

function hasUniqueCaseInsensitiveKeys(values: Readonly<Record<string, string>>): boolean {
  const normalizedKeys = Object.keys(values).map((name) => name.toLowerCase());
  return new Set(normalizedKeys).size === normalizedKeys.length;
}

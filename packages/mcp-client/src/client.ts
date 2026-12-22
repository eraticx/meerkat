import {
  attachToolRegistrationMetadata,
  Tool,
  toolParametersFromSchema,
  type AgentTool,
  type AgentToolExecutionContext,
  type AgentToolSet,
  type ToolAnnotations,
  type ToolResult,
} from "@meerkat/tool-execution";
import {
  McpClient,
  McpInitializeRejectedError,
  McpTimeoutError,
  STATELESS_PROTOCOL_VERSION,
  type McpProtocolMode,
  type Tool as McpSdkTool,
} from "@earendil-works/pi-mcp";
import { createMcpTransport } from "./transport.js";

import type {
  McpConnectionConfiguration,
  McpToolDiscoveryPage,
  McpToolSession,
  McpToolSessionOptions,
} from "./types.js";

const CONNECTION_TIMEOUT_MS = 30_000;
const STATELESS_RESTART_TIMEOUT_MS = 10_000;
const TOOL_CALL_TIMEOUT_MS = 120_000;

/**
 * Connects one configured MCP server and adapts its discovered tools to the Agent runtime.
 *
 * The returned session owns the transport. Callers must close it when the session scope ends.
 * STDIO inherits only the SDK's safe environment allowlist plus explicitly configured values.
 *
 * @param configuration - Validated STDIO or Streamable HTTP connection values.
 * @param signal - Optional cancellation signal while connecting and discovering tools.
 * @param options - Optional tool namespace and HTTP authentication policy.
 * @returns Caller-scoped model tools backed by the live MCP client session.
 * @throws When initialization or tool discovery fails.
 */
export async function connectMcpTools(
  configuration: McpConnectionConfiguration,
  signal?: AbortSignal,
  options: McpToolSessionOptions = {},
): Promise<McpToolSession> {
  const session = await connectMcpSession(configuration, signal, options);
  try {
    let page: McpToolDiscoveryPage;
    do {
      page = await session.discoverNext(signal);
    } while (page.nextCursor !== null);
    return session;
  } catch (error) {
    await session.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Connects one MCP server without eagerly loading its complete tool catalog.
 *
 * @param configuration - Validated STDIO or Streamable HTTP connection values.
 * @param signal - Optional cancellation signal while establishing the transport.
 * @param options - Optional tool namespace and HTTP authentication policy.
 * @returns A caller-scoped session; Pi loads and validates the full catalog on first discovery.
 * @throws When transport initialization fails.
 */
export async function connectMcpSession(
  configuration: McpConnectionConfiguration,
  signal?: AbortSignal,
  options: McpToolSessionOptions = {},
): Promise<McpToolSession> {
  try {
    const client = await openMcpClient(
      configuration,
      "auto",
      CONNECTION_TIMEOUT_MS,
      signal,
      options,
    );
    return createSession(client, options.toolNamespace);
  } catch (error) {
    // Mirror Pi 1.8's MCP runtime: a stdio server that only speaks MCP 2026-07-28 may exit or
    // refuse server/discover after rejecting initialize, so retry once in stateless mode.
    const shouldRetryStatelessStdio =
      configuration.transport === "stdio" &&
      !signal?.aborted &&
      error instanceof McpInitializeRejectedError &&
      !(error.discoverError instanceof McpTimeoutError);
    if (!shouldRetryStatelessStdio) throw error;
    try {
      const client = await openMcpClient(
        configuration,
        STATELESS_PROTOCOL_VERSION,
        Math.min(STATELESS_RESTART_TIMEOUT_MS, CONNECTION_TIMEOUT_MS),
        signal,
        options,
      );
      return createSession(client, options.toolNamespace);
    } catch (retryError) {
      if (signal?.aborted) throw retryError;
      throw error;
    }
  }
}

async function openMcpClient(
  configuration: McpConnectionConfiguration,
  protocol: McpProtocolMode,
  connectTimeoutMs: number,
  signal: AbortSignal | undefined,
  options: McpToolSessionOptions,
): Promise<McpClient> {
  signal?.throwIfAborted();
  const client = new McpClient({
    name: "meerkat",
    version: "0.1.0",
    protocol,
    requestTimeoutMs: CONNECTION_TIMEOUT_MS,
    connectTimeoutMs,
  });
  const transport = createMcpTransport(
    configuration,
    undefined,
    options.authProvider,
    options.fetch,
  );
  let cancellation: Promise<void> | undefined;
  const abort = () => {
    cancellation ??= client.close().catch(() => undefined);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await client.connect(transport);
    signal?.throwIfAborted();
    return client;
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
    await cancellation;
  }
}

function createSession(client: McpClient, toolNamespace: string | undefined): McpToolSession {
  const names = new Set<string>();
  const remoteNames = new Set<string>();
  const tools: Record<string, AgentTool> = {};
  let catalogLoaded = false;
  let closed = false;
  let closePromise: Promise<void> | null = null;
  let pendingDiscovery = Promise.resolve();
  const toolNamePrefix = createModelToolPrefix(toolNamespace);

  const discoverNext = async (signal?: AbortSignal): Promise<McpToolDiscoveryPage> => {
    if (closed) throw new Error("MCP session is closed.");
    if (catalogLoaded) return { tools: {}, nextCursor: null };
    // Servers without the tools capability (resources/prompts only) do not answer tools/list.
    const listed = client.serverCapabilities?.tools
      ? await client.listTools({
          timeoutMs: CONNECTION_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
        })
      : [];
    const pageTools = adaptToolPage(client, listed, remoteNames, names, toolNamePrefix);
    Object.assign(tools, pageTools);
    for (const tool of listed) remoteNames.add(tool.name);
    for (const name of Object.keys(pageTools)) names.add(name);
    catalogLoaded = true;
    return { tools: pageTools, nextCursor: null };
  };

  return {
    tools: tools satisfies AgentToolSet,
    discoverNext: (signal) => {
      const result = pendingDiscovery.then(() => discoverNext(signal));
      pendingDiscovery = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    close: () => {
      closePromise ??= (async () => {
        closed = true;
        await pendingDiscovery.catch(() => undefined);
        await client.close();
      })();
      return closePromise;
    },
  };
}

function adaptToolPage(
  client: McpClient,
  listedTools: readonly McpSdkTool[],
  existingRemoteNames: ReadonlySet<string>,
  existingModelNames: ReadonlySet<string>,
  toolNamePrefix: string,
): AgentToolSet {
  const pageRemoteNames = new Set<string>();
  const modelNames = new Set(existingModelNames);
  const tools: Record<string, AgentTool> = {};
  for (const tool of listedTools) {
    if (existingRemoteNames.has(tool.name) || pageRemoteNames.has(tool.name)) {
      throw new Error("MCP tool names must be unique.");
    }
    pageRemoteNames.add(tool.name);
    const modelName = createModelToolName(tool.name, modelNames, toolNamePrefix);
    modelNames.add(modelName);
    tools[modelName] = new McpTool(client, modelName, tool);
  }
  return tools;
}

/** Adapts MCP input/output schemas and unverified hints without changing approval policy. */
export class McpTool extends Tool {
  public constructor(client: McpClient, modelName: string, tool: McpSdkTool) {
    const annotations = toToolAnnotations(tool);
    super({
      name: modelName,
      label: tool.title ?? tool.annotations?.title ?? modelName,
      description:
        tool.description ?? tool.title ?? tool.annotations?.title ?? `MCP 工具 ${tool.name}`,
      parameters: toolParametersFromSchema(tool.inputSchema),
      inputSchema: tool.inputSchema,
      ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
      ...(annotations ? { annotations } : {}),
      execute: (input, context) => this.call(client, tool, input, context),
    });
    attachToolRegistrationMetadata(this, {
      requiresApproval: true,
      permission: {
        kind: "other",
        check: () => ({ behavior: "ask", reason: "MCP 工具执行需要用户确认。" }),
      },
    });
  }

  private async call(
    client: McpClient,
    tool: McpSdkTool,
    input: unknown,
    context: AgentToolExecutionContext,
  ): Promise<ToolResult> {
    const result = await client.callTool(tool.name, toArguments(input), {
      timeoutMs: TOOL_CALL_TIMEOUT_MS,
      ...(context.abortSignal ? { signal: context.abortSignal } : {}),
    });
    return normalizeToolResult(result);
  }
}

/** Retains only Pi-supported boolean hints, including explicit false values. */
function toToolAnnotations(tool: McpSdkTool): ToolAnnotations | undefined {
  const hints = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;
  const annotations: ToolAnnotations = Object.fromEntries(
    hints.flatMap((hint) => {
      const value = tool.annotations?.[hint];
      return typeof value === "boolean" ? [[hint, value]] : [];
    }),
  );
  return Object.keys(annotations).length ? annotations : undefined;
}

function createModelToolPrefix(namespace: string | undefined): string {
  const normalized = namespace?.replace(/[^A-Za-z0-9_-]/g, "_").replace(/^_+|_+$/g, "");
  return normalized ? `mcp__${normalized.slice(0, 36)}__` : "mcp__";
}

function createModelToolName(name: string, existing: ReadonlySet<string>, prefix: string): string {
  const normalized = name.replace(/[^A-Za-z0-9_-]/g, "_").replace(/^_+|_+$/g, "") || "tool";
  const base = `${prefix}${normalized.slice(0, Math.max(1, 64 - prefix.length))}`;
  let candidate = base;
  let suffix = 2;
  while (existing.has(candidate)) {
    const marker = `__${suffix++}`;
    candidate = `${base.slice(0, 64 - marker.length)}${marker}`;
  }
  return candidate;
}

function toArguments(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

/** Converts MCP content once, retaining structured data outside the model-visible text. */
function normalizeToolResult(result: Awaited<ReturnType<McpClient["callTool"]>>): ToolResult {
  if ("toolResult" in result) {
    const value = result.toolResult;
    return {
      content: readableContent(structuredContentBlocks(value) ?? [], value, result.isError),
      details: value,
      // The transport returns JSON; preserve structured values without inventing a schema.
      ...(value === undefined
        ? {}
        : { structuredContent: value as Exclude<ToolResult["structuredContent"], undefined> }),
      ...(result.isError === undefined ? {} : { isError: result.isError }),
    };
  }
  const content = result.content.map((item): ToolResult["content"][number] => {
    switch (item.type) {
      case "text":
        return { type: "text", text: item.text };
      case "image":
        return { type: "image", mimeType: item.mimeType, data: item.data };
      case "audio":
        return { type: "text", text: "工具返回了音频内容。" };
      case "resource":
        return "text" in item.resource
          ? { type: "text", text: `${item.resource.uri}\n${item.resource.text}` }
          : item.resource.mimeType?.startsWith("image/")
            ? {
                type: "image",
                mimeType: item.resource.mimeType,
                data: item.resource.blob,
              }
            : { type: "text", text: `资源：${item.resource.uri}` };
      case "resource_link":
        return {
          type: "text",
          text: `${item.name}: ${item.uri}${item.description ? `\n${item.description}` : ""}`,
        };
    }
  });
  return {
    content: readableContent(content, result.structuredContent, result.isError),
    details: result.structuredContent ?? null,
    // The upstream output schema describes this business value, not the native Pi MCP envelope.
    ...(result.structuredContent === undefined
      ? {}
      : {
          structuredContent: result.structuredContent as Exclude<
            ToolResult["structuredContent"],
            undefined
          >,
        }),
    ...(result.isError === undefined ? {} : { isError: result.isError }),
  };
}

/** Keeps existing readable text; otherwise uses structured data or a concise error fallback. */
function readableContent(
  content: ToolResult["content"],
  structuredContent: unknown,
  isError: boolean | undefined,
): ToolResult["content"] {
  if (!content.some((block) => block.type === "text" && block.text.trim().length > 0)) {
    const structuredText =
      structuredContent === undefined ? "" : formatStructuredResult(structuredContent);
    if (structuredText.trim()) content.push({ type: "text", text: structuredText });
    else if (isError)
      content.push({ type: "text", text: "MCP 工具执行失败，但未提供可读错误内容。" });
    else if (content.length === 0) content.push({ type: "text", text: "工具没有返回内容。" });
  }
  return content;
}

function structuredContentBlocks(value: unknown): ToolResult["content"] | null {
  const items = Array.isArray(value) ? value : [value];
  if (items.length === 0) return null;
  const blocks = items.map((item): ToolResult["content"][number] | null => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (record["type"] === "text" && typeof record["text"] === "string") {
      return { type: "text", text: record["text"] };
    }
    if (
      record["type"] === "image" &&
      typeof record["mimeType"] === "string" &&
      typeof record["data"] === "string"
    ) {
      return { type: "image", mimeType: record["mimeType"], data: record["data"] };
    }
    if (
      record["type"] === "data" &&
      typeof record["mediaType"] === "string" &&
      record["mediaType"].startsWith("image/") &&
      typeof record["data"] === "string"
    ) {
      return { type: "image", mimeType: record["mediaType"], data: record["data"] };
    }
    return null;
  });
  return blocks.every((block) => block !== null) ? (blocks as ToolResult["content"]) : null;
}

function formatStructuredResult(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "工具没有返回内容。";
  const serialized = JSON.stringify(value, null, 2);
  return serialized ?? "工具没有返回内容。";
}

#!/usr/bin/env node

import {
  MeerkatApiError,
  abortSession,
  compactSession,
  configureMeerkatClient,
  createSession,
  forkSession,
  getSessionTree,
  listSessions,
  promptSession,
  request,
  setSessionName,
  watchRuntimeEvents,
} from "@meerkat/local-client";
import {
  createSessionRequestSchema,
  listModelProvidersResponseSchema,
  type ListModelProvidersResponse,
  type RuntimeStreamFrame,
  type StreamPreview,
} from "@meerkat/protocol";
import { handleRuntimeCommand } from "./runtime-commands.js";

const DEFAULT_BACKEND_URL = "http://127.0.0.1:16767";
const BOOLEAN_OPTIONS = new Set(["at", "json"]);

interface ParsedArguments {
  readonly positionals: readonly string[];
  readonly options: ReadonlyMap<string, string | true>;
}

await run().catch((error: unknown) => {
  if (error instanceof MeerkatApiError) {
    process.stderr.write(`${error.code}: ${error.message}\n`);
  } else {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.exitCode = 1;
});

/** Parses one CLI invocation and dispatches explicit Pi Session commands. */
async function run(): Promise<void> {
  const [command = "help", ...rawArguments] = process.argv.slice(2);
  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }
  configureMeerkatClient({
    url: process.env["MEERKAT_BACKEND_URL"] ?? DEFAULT_BACKEND_URL,
    token: process.env["MEERKAT_SESSION_TOKEN"] ?? "",
  });
  const args = parseArguments(rawArguments);
  if (await handleRuntimeCommand(command, args)) return;
  switch (command) {
    case "sessions":
      await printSessions(args);
      return;
    case "models":
      await printModels(args);
      return;
    case "new":
      await createNewSession(args);
      return;
    case "prompt":
      await runPrompt(args);
      return;
    case "watch":
      await watch(args);
      return;
    case "abort":
      await abort(args);
      return;
    case "compact":
      await compact(args);
      return;
    case "tree":
      await printTree(args);
      return;
    case "fork":
      await fork(args);
      return;
    case "name":
      await name(args);
      return;
    default:
      throw new Error(`未知命令：${command}。运行 meerkat help 查看可用命令。`);
  }
}

async function printSessions(args: ParsedArguments): Promise<void> {
  requireArguments(args, ["json"], []);
  const sessions = await listSessions();
  if (hasFlag(args, "json")) {
    process.stdout.write(`${JSON.stringify(sessions)}\n`);
    return;
  }
  for (const session of sessions) {
    process.stdout.write(
      `${session.sessionId}\t${session.name ?? "(未命名)"}\t${session.model?.provider ?? "-"}/${session.model?.modelId ?? "-"}\n`,
    );
  }
}

async function printModels(args: ParsedArguments): Promise<void> {
  requireArguments(args, ["json"], []);
  const data = await loadModels();
  if (hasFlag(args, "json")) {
    process.stdout.write(`${JSON.stringify(data)}\n`);
    return;
  }
  for (const provider of data.providers) {
    process.stdout.write(
      `${provider.id}\t${provider.enabled ? "enabled" : "disabled"}\t${provider.name}\n`,
    );
    for (const model of provider.models) {
      const selected =
        data.lastUsedModel?.providerId === provider.id && data.lastUsedModel.modelId === model.id
          ? " *"
          : "";
      process.stdout.write(
        `  ${model.id}\t${model.enabled ? "enabled" : "disabled"}\t${model.label}${selected}\n`,
      );
    }
  }
}

async function createNewSession(args: ParsedArguments): Promise<void> {
  requireArguments(
    args,
    ["agent", "json", "model", "permission", "project", "provider", "thinking"],
    [],
  );
  const models = await loadModels();
  const selection = selectModel(models, option(args, "provider"), option(args, "model"));
  const session = await createSession(
    createSessionRequestSchema.parse({
      providerId: selection.providerId,
      modelId: selection.modelId,
      ...(option(args, "project") ? { projectId: option(args, "project") } : {}),
      ...(option(args, "agent") ? { agentId: option(args, "agent") } : {}),
      ...(option(args, "permission") ? { permissionMode: option(args, "permission") } : {}),
      ...(option(args, "thinking") ? { thinkingLevel: option(args, "thinking") } : {}),
    }),
  );
  process.stdout.write(`${hasFlag(args, "json") ? JSON.stringify(session) : session.sessionId}\n`);
}

async function runPrompt(args: ParsedArguments): Promise<void> {
  requireOptions(args, ["json"]);
  const sessionId = args.positionals[0] ?? "";
  const message = args.positionals.slice(1).join(" ").trim();
  if (!sessionId || !message) {
    throw new Error("prompt 需要 <session-id> 和非空消息；消息以 -- 开头时请先使用 -- 分隔。");
  }

  const interrupt = createInterruptController();
  const iterator = watchRuntimeEvents(sessionId, { signal: interrupt.signal })[
    Symbol.asyncIterator
  ]();
  const renderer = new SessionRenderer(hasFlag(args, "json"));
  try {
    const initial = await iterator.next();
    if (initial.done || initial.value.event !== "session_snapshot") {
      throw new Error("Session 事件流未返回初始 snapshot。");
    }
    renderer.write(initial.value);
    const acceptance = await promptSession(sessionId, { message });
    if (hasFlag(args, "json"))
      process.stdout.write(`${JSON.stringify({ event: "accepted", data: acceptance })}\n`);
    if (acceptance.disposition !== "accepted" || !acceptance.run) return;
    while (true) {
      const next = await iterator.next();
      if (next.done) break;
      renderer.write(next.value);
      if (
        next.value.event === "committed" &&
        next.value.data.runId === acceptance.run.id &&
        ["run.completed", "run.failed", "run.cancelled", "run.interrupted"].includes(
          next.value.data.type,
        )
      )
        break;
    }
  } finally {
    interrupt.abort();
    await iterator.return?.();
    renderer.finish();
    interrupt.dispose();
  }
}

async function watch(args: ParsedArguments): Promise<void> {
  requireArguments(args, ["json"], ["session-id"]);
  const interrupt = createInterruptController();
  const renderer = new SessionRenderer(hasFlag(args, "json"));
  try {
    for await (const frame of watchRuntimeEvents(args.positionals[0] ?? "", {
      signal: interrupt.signal,
    })) {
      renderer.write(frame);
    }
  } finally {
    renderer.finish();
    interrupt.dispose();
  }
}

async function abort(args: ParsedArguments): Promise<void> {
  requireArguments(args, [], ["session-id"]);
  await abortSession(args.positionals[0] ?? "");
}

async function compact(args: ParsedArguments): Promise<void> {
  requireOptions(args, []);
  const sessionId = args.positionals[0] ?? "";
  if (!sessionId) throw new Error("compact 需要 <session-id>。");
  const customInstructions = args.positionals.slice(1).join(" ").trim();
  await compactSession(sessionId, customInstructions ? { customInstructions } : {});
}

async function printTree(args: ParsedArguments): Promise<void> {
  requireArguments(args, [], ["session-id"]);
  process.stdout.write(
    `${JSON.stringify(await getSessionTree(args.positionals[0] ?? ""), null, 2)}\n`,
  );
}

async function fork(args: ParsedArguments): Promise<void> {
  requireArguments(args, ["at", "json"], ["session-id", "entry-id"]);
  const result = await forkSession(args.positionals[0] ?? "", {
    entryId: args.positionals[1] ?? "",
    position: hasFlag(args, "at") ? "at" : "before",
  });
  process.stdout.write(
    `${hasFlag(args, "json") ? JSON.stringify(result) : result.session.sessionId}\n`,
  );
}

async function name(args: ParsedArguments): Promise<void> {
  requireOptions(args, []);
  const sessionId = args.positionals[0] ?? "";
  const value = args.positionals.slice(1).join(" ").trim();
  if (!sessionId || !value) throw new Error("name 需要 <session-id> 和非空名称。");
  await setSessionName(sessionId, value);
}

async function loadModels(): Promise<ListModelProvidersResponse> {
  const response = await request("/api/model-providers");
  return listModelProvidersResponseSchema.parse(await response.json());
}

function selectModel(
  data: ListModelProvidersResponse,
  requestedProvider: string | undefined,
  requestedModel: string | undefined,
): { providerId: string; modelId: string } {
  const provider = requestedProvider
    ? data.providers.find(({ id }) => id === requestedProvider)
    : (data.providers.find(
        ({ id, enabled, models }) =>
          enabled &&
          id === data.lastUsedModel?.providerId &&
          models.some((model) => model.enabled && model.type === "chat"),
      ) ??
      data.providers.find(
        ({ enabled, models }) =>
          enabled && models.some((model) => model.enabled && model.type === "chat"),
      ));
  if (!provider?.enabled)
    throw new Error("没有可用的对话模型提供商；运行 meerkat models 查看配置。");
  const model = requestedModel
    ? provider.models.find(({ id }) => id === requestedModel)
    : (provider.models.find(
        ({ id, enabled, type }) =>
          enabled &&
          type === "chat" &&
          provider.id === data.lastUsedModel?.providerId &&
          id === data.lastUsedModel.modelId,
      ) ?? provider.models.find(({ enabled, type }) => enabled && type === "chat"));
  if (!model?.enabled || model.type !== "chat")
    throw new Error("没有可用对话模型；运行 meerkat models 查看配置。");
  return { providerId: provider.id, modelId: model.id };
}

/** 渲染持久事件流；预览与提交增量按响应及偏移去重，终态以 Run 为准。 */
class SessionRenderer {
  private textOpen = false;
  private responseKey: string | null = null;
  private readonly offsets = new Map<number, number>();

  public constructor(private readonly json: boolean) {}

  public write(frame: RuntimeStreamFrame): void {
    if (this.json) {
      process.stdout.write(`${JSON.stringify(frame)}\n`);
      return;
    }
    if (frame.event === "session_snapshot") {
      process.stderr.write(`session=${frame.data.sessionId}\n`);
    } else if (frame.event === "preview" || frame.event === "committed") {
      const event = frame.data;
      if (event.type === "model.text_delta") this.writeDelta(event.data);
      if (
        frame.event === "committed" &&
        ["run.completed", "run.failed", "run.cancelled", "run.interrupted"].includes(event.type)
      ) {
        this.lineBreak();
        if (event.type === "run.failed" || event.type === "run.interrupted")
          process.stderr.write(`[${event.type}] ${event.data.resultCode ?? ""}\n`);
      }
    } else if (frame.event === "live") {
      const live = frame.data.frame;
      if (live.event === "tool_progress" && live.data.type === "tool_execution_start") {
        this.lineBreak();
        process.stderr.write(`[tool] ${live.data.toolName}\n`);
      } else if (live.event === "extension_ui") {
        this.lineBreak();
        process.stderr.write(
          live.data.type === "session_tool_approval_request"
            ? `[approval] ${live.data.id} ${live.data.title}\n${live.data.message}\n`
            : `[ui] ${live.data.id} ${live.data.method}\n`,
        );
      } else if (live.event === "extension_error") {
        this.lineBreak();
        process.stderr.write(`[extension] ${live.data.error}\n`);
      }
    }
  }

  public finish(): void {
    this.lineBreak();
  }

  private writeDelta(delta: StreamPreview["data"]): void {
    if (this.responseKey !== delta.responseKey) {
      if (this.responseKey !== null && BigInt(delta.responseKey) < BigInt(this.responseKey)) return;
      this.responseKey = delta.responseKey;
      this.offsets.clear();
    }
    const shown = this.offsets.get(delta.contentIndex) ?? delta.startOffset;
    if (delta.endOffset <= shown) return;
    process.stdout.write(delta.delta.slice(Math.max(0, shown - delta.startOffset)));
    this.offsets.set(delta.contentIndex, delta.endOffset);
    this.textOpen = true;
  }

  private lineBreak(): void {
    if (!this.textOpen) return;
    process.stdout.write("\n");
    this.textOpen = false;
  }
}

function parseArguments(values: readonly string[]): ParsedArguments {
  const positionals: string[] = [];
  const options = new Map<string, string | true>();
  let positionalOnly = false;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index] ?? "";
    if (value === "--") {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && value.startsWith("--")) {
      const key = value.slice(2);
      if (!key || options.has(key)) throw new Error(`无效或重复选项：${value}`);
      if (BOOLEAN_OPTIONS.has(key)) options.set(key, true);
      else {
        const optionValue = values[index + 1];
        if (!optionValue || optionValue.startsWith("--")) throw new Error(`${value} 缺少值。`);
        options.set(key, optionValue);
        index += 1;
      }
    } else {
      positionals.push(value);
    }
  }
  return { positionals, options };
}

function requireArguments(
  args: ParsedArguments,
  allowedOptions: readonly string[],
  positionalNames: readonly string[],
): void {
  requireOptions(args, allowedOptions);
  if (args.positionals.length !== positionalNames.length) {
    throw new Error(`当前命令需要参数：${positionalNames.join(" ") || "无"}。`);
  }
}

function requireOptions(args: ParsedArguments, allowedOptions: readonly string[]): void {
  for (const key of args.options.keys()) {
    if (!allowedOptions.includes(key)) throw new Error(`当前命令不支持 --${key}。`);
  }
}

function option(args: ParsedArguments, name: string): string | undefined {
  const value = args.options.get(name);
  return typeof value === "string" ? value : undefined;
}

function hasFlag(args: ParsedArguments, name: string): boolean {
  return args.options.get(name) === true;
}

function createInterruptController(): {
  signal: AbortSignal;
  abort: () => void;
  dispose: () => void;
} {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  return {
    signal: controller.signal,
    abort,
    dispose: () => {
      process.off("SIGINT", abort);
      process.off("SIGTERM", abort);
    },
  };
}

function printHelp(): void {
  process.stdout.write(`Meerkat CLI

Usage:
  meerkat sessions [--json]
  meerkat models [--json]
  meerkat new [--provider id] [--model id] [--project id] [--agent id]
              [--permission auto-approve|full-access] [--thinking level] [--json]
  meerkat prompt [--json] <session-id> <message...>
  meerkat watch [--json] <session-id>
  meerkat abort <session-id>
  meerkat compact <session-id> [custom instructions...]
  meerkat tree <session-id>
  meerkat fork [--at] [--json] <session-id> <entry-id>
  meerkat name <session-id> <name...>
  meerkat runs <session-id> [--cursor token] [--limit 20] [--json]
  meerkat run <session-id> <run-id> [--snapshot] [--json]
  meerkat run-entries <session-id> <run-id> [--after record-id] [--limit 20] [--json]
  meerkat run-approvals <session-id> <run-id> [--cursor token] [--limit 20] [--json]
  meerkat run-draft <session-id> <run-id> [--cursor token] [--json]
  meerkat cancel-run <session-id> <run-id> [--json]
  meerkat tool-invocations <session-id> <run-id> [--parent id|null] [--cursor token] [--limit 20] [--json]
  meerkat tool-invocation <session-id> <invocation-id> [--json]
  meerkat tool-approval <session-id> <approval-id> approve|reject [--json]
  meerkat run-events <session-id> <run-id> [--after seq] [--limit 100 | --follow] [--json]
  meerkat session-events <session-id> [--after record-id] [--limit 100 | --follow] [--json]

Connection:
  MEERKAT_BACKEND_URL defaults to ${DEFAULT_BACKEND_URL}
  MEERKAT_SESSION_TOKEN supplies the Backend bearer token
`);
}

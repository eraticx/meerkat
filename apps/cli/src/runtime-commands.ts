import {
  cancelSessionRun,
  decideSessionToolApproval,
  getRunEvents,
  getRunEntries,
  getRunDraft,
  getSessionRun,
  getSessionRunSnapshot,
  getSessionRuntimeEvents,
  getSessionToolInvocation,
  listRunToolInvocations,
  listRunToolApprovals,
  listSessionRuns,
  watchRuntimeEvents,
} from "@meerkat/local-client";

interface RuntimeArguments {
  readonly positionals: readonly string[];
  readonly options: ReadonlyMap<string, string | true>;
}
const commands = new Set([
  "runs",
  "run",
  "run-entries",
  "run-approvals",
  "run-draft",
  "cancel-run",
  "tool-invocations",
  "tool-invocation",
  "tool-approval",
  "run-events",
  "session-events",
]);

/** Dispatches explicit runtime inspection/decisions; never executes tools or infers an approval ID. */
export async function handleRuntimeCommand(
  command: string,
  args: RuntimeArguments,
): Promise<boolean> {
  if (!commands.has(command)) return false;
  const count =
    command === "runs" || command === "session-events" ? 1 : command === "tool-approval" ? 3 : 2;
  const allowed = new Set([
    "json",
    ...(["runs", "tool-invocations", "run-approvals"].includes(command) ? ["cursor", "limit"] : []),
    ...(command === "run-entries" ? ["after", "limit"] : []),
    ...(command === "run-draft" ? ["cursor"] : []),
    ...(command.endsWith("events") ? ["after", "limit", "follow"] : []),
    ...(command === "run" ? ["snapshot"] : []),
    ...(command === "tool-invocations" ? ["parent"] : []),
  ]);
  if (args.positionals.length !== count || args.positionals.some((value) => !value))
    throw new Error(`${command} 参数数量无效；运行 meerkat help 查看用法。`);
  for (const key of args.options.keys())
    if (!allowed.has(key)) throw new Error(`${command} 不支持 --${key}。`);
  if (args.options.has("snapshot") && args.options.get("snapshot") !== true)
    throw new Error("--snapshot 是快照读取开关，不接受参数。");
  const text = (key: string) => {
    const value = args.options.get(key);
    return typeof value === "string" ? value : undefined;
  };
  const rawLimit = text("limit");
  if (rawLimit !== undefined && !/^[1-9]\d*$/.test(rawLimit))
    throw new Error("limit 必须为正整数。");
  const cursor = text("cursor");
  const options = {
    ...(cursor === undefined ? {} : { cursor }),
    ...(rawLimit === undefined ? {} : { limit: Number(rawLimit) }),
  };
  const sessionId = args.positionals[0] ?? "";
  const id = args.positionals[1] ?? "";
  if (args.options.has("follow")) {
    if (args.options.get("follow") !== true || rawLimit !== undefined)
      throw new Error("--follow 是持续订阅开关，不能与 --limit 同时使用。");
    await followEvents(sessionId, command === "run-events" ? id : undefined, text("after"));
    return true;
  }
  let result: unknown;
  switch (command) {
    case "runs":
      result = await listSessionRuns(sessionId, options);
      break;
    case "run":
      result =
        args.options.get("snapshot") === true
          ? await getSessionRunSnapshot(sessionId, id)
          : await getSessionRun(sessionId, id);
      break;
    case "cancel-run":
      result = await cancelSessionRun(sessionId, id);
      break;
    case "run-entries":
      result = await getRunEntries(sessionId, id, text("after") ?? "0", options);
      break;
    case "run-approvals":
      result = await listRunToolApprovals(sessionId, id, options);
      break;
    case "run-draft":
      result = await getRunDraft(sessionId, id, options);
      break;
    case "tool-invocations": {
      const parent = text("parent");
      result = await listRunToolInvocations(sessionId, id, {
        ...options,
        ...(parent === undefined ? {} : { parentInvocationId: parent === "null" ? null : parent }),
      });
      break;
    }
    case "tool-invocation":
      result = await getSessionToolInvocation(sessionId, id);
      break;
    case "tool-approval": {
      const decision = args.positionals[2];
      if (decision !== "approve" && decision !== "reject")
        throw new Error("审批决定必须为 approve 或 reject。");
      result = await decideSessionToolApproval(sessionId, id, { decision });
      break;
    }
    case "run-events":
      result = await getRunEvents(sessionId, id, text("after") ?? "0", options);
      break;
    case "session-events":
      result = await getSessionRuntimeEvents(sessionId, text("after") ?? "0", options);
      break;
  }
  process.stdout.write(
    `${JSON.stringify(result, null, args.options.get("json") === true ? undefined : 2)}\n`,
  );
  return true;
}

/** Streams one validated frame per line, honoring stdout backpressure and releasing HTTP on signals. */
async function followEvents(
  sessionId: string,
  runId: string | undefined,
  after: string | undefined,
): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    for await (const frame of watchRuntimeEvents(sessionId, {
      signal: controller.signal,
      ...(runId === undefined ? {} : { runId }),
      ...(after === undefined ? {} : { after }),
    })) {
      if (!process.stdout.write(`${JSON.stringify(frame)}\n`)) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            process.stdout.off("drain", finish);
            controller.signal.removeEventListener("abort", finish);
            resolve();
          };
          process.stdout.once("drain", finish);
          controller.signal.addEventListener("abort", finish, { once: true });
          if (controller.signal.aborted) finish();
        });
      }
    }
  } finally {
    controller.abort();
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}

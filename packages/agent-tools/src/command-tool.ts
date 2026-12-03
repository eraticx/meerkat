import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  createRegisteredTool,
  textToolResult,
  type AgentTool,
  type AgentToolExecutionContext,
} from "@meerkat/tool-execution";

import {
  withCommandFileRemovals,
  type CommandFileMutationOptions,
} from "./command-file-mutations.js";
import {
  assessCommandSafety,
  commandsHaveOnlyWorkspaceArguments,
  commandsHaveRemoteResource,
  commandsHaveUnsafeOptions,
  forbiddenCommandReason,
} from "./command-safety.js";
import {
  COMMAND_SHELL_LABEL,
  executeWorkspaceCommand,
  type CommandExecutionOptions,
  type CommandResult,
} from "./command-executor.js";
import {
  extractCommandDirectory,
  parseCommandPrefixes,
  type CommandPrefix,
} from "./command-permission.js";
import {
  commandsHaveSensitiveArguments,
  isSensitivePath,
  SENSITIVE_PATH_REASON,
} from "./path-safety.js";
import {
  integerProperty,
  objectSchema,
  optionalString,
  requiredString,
  stringProperty,
} from "./tool-input.js";
import { resolveExistingToolPath, toWorkspacePath } from "./workspace-path.js";

const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
const MAX_COMMAND_TIMEOUT_MS = 600_000;

/** Pi 已转换并校验的命令参数；默认值和字符串业务语义仍由工具处理。 */
interface CommandToolInput {
  command: string;
  cwd?: string;
  timeout_ms?: number;
}

/**
 * Creates the approval-gated command tool for one canonical workspace.
 *
 * @param getCanonicalRoot - Resolves the canonical workspace directory for the active Session.
 * @param isCommandAllowed - Optional persisted command-prefix matcher supplied by the host.
 * @param commandOutputDirectory - Meerkat-owned directory for complete truncated output files.
 * @param additionalRoots - Canonical attached directories included in the workspace boundary.
 * @param fileMutations - Optional bounded removal observer using Pi's public same-file queue.
 * @returns A command tool that asks before using an external working directory or risky command.
 */
export function createCommandTool(
  getCanonicalRoot: () => Promise<string>,
  isCommandAllowed?: (commands: readonly CommandPrefix[]) => boolean | Promise<boolean>,
  commandOutputDirectory?: string,
  additionalRoots: readonly string[] = [],
  fileMutations?: CommandFileMutationOptions,
): AgentTool {
  const tool = createRegisteredTool({
    name: "bash",
    description: `通过 ${COMMAND_SHELL_LABEL} 执行一条非交互开发命令。系统 shell 默认以真实工作区根目录作为工作目录；不要在 command 中使用 cd 切换工作目录，子目录通过 cwd 参数指定。命令输出会实时返回；超出显示上限时完整输出保存到 Meerkat 运行数据目录。自动审批模式可直接执行工作区内已识别的本地开发命令；依赖变更、联网、发布、部署及其他风险未知的命令需要用户审批。删除和移动文件使用 rm/mv，需按命令权限审批执行。多项必须使用 Shell 的检查按顺序执行。`,
    promptSnippet: "执行受权限和工作区边界约束的非交互 Shell 命令",
    promptGuidelines: [
      "读取文件片段优先使用 read 的 offset/limit；例如第 100～200 行使用 offset=100、limit=101。搜索和计数使用 grep，目录发现使用 find/ls；专用工具无法合理表达必要操作时，再使用范围明确的 bash 命令。",
      "使用 bash 执行开发命令；通过 cwd 指定子目录，不要在 command 中使用 cd。",
      "删除和移动文件使用 rm/mv，需按命令权限审批执行。",
      "多项必须使用 Shell 且参数已知的检查可合并为一次顺序命令，保留各项结果和错误；不要并行调用 bash，也不要仅为减少调用数将文件检索包装成 Shell。",
    ],
    executionMode: "sequential",
    inputSchema: objectSchema(
      {
        command: stringProperty(
          "要执行的非空、非交互 shell 命令；命令默认在 cwd 中运行，不要使用 cd 切换工作目录。",
        ),
        cwd: stringProperty("工作目录，默认为主要目录；支持其相对路径，附加目录请使用绝对路径。"),
        timeout_ms: integerProperty(
          `超时时间（毫秒），默认为 ${DEFAULT_COMMAND_TIMEOUT_MS}，最大为 ${MAX_COMMAND_TIMEOUT_MS}。`,
          1_000,
          MAX_COMMAND_TIMEOUT_MS,
        ),
      },
      ["command"],
    ),
    requiresApproval: true,
    permission: {
      kind: "command",
      check: async (input, permissionContext) => {
        const command = requiredString(input, "command");
        const forbiddenReason = forbiddenCommandReason(command);
        if (forbiddenReason) return { behavior: "deny", reason: forbiddenReason };
        const root = await getCanonicalRoot();
        let prepared: PreparedCommand;
        try {
          prepared = await prepareCommand(
            root,
            command,
            optionalString(input, "cwd") ?? ".",
            false,
            additionalRoots,
          );
        } catch {
          return { behavior: "ask", reason: "命令工作目录不存在、不可访问或位于工作区外。" };
        }
        if (prepared.sensitiveDirectory) return { behavior: "ask", reason: SENSITIVE_PATH_REASON };
        const commands = parseCommandPrefixes(prepared.command);
        if (!commands) {
          return { behavior: "ask", reason: "Shell 语法无法安全解析。" };
        }
        if (commands.some((entry) => entry[0] === "cd")) {
          return {
            behavior: "ask",
            reason:
              "无法统一确定命令执行目录；请通过 cwd 指定目录，或使用单个静态 cd 目录 && 简单命令。",
          };
        }
        if (commandsHaveRemoteResource(commands)) {
          return { behavior: "ask", reason: "命令包含显式网络资源。" };
        }
        if (commandsHaveSensitiveArguments(commands)) {
          return { behavior: "ask", reason: SENSITIVE_PATH_REASON };
        }
        if (
          !(await commandsHaveOnlyWorkspaceArguments(root, commands, prepared.cwd, additionalRoots))
        ) {
          return {
            behavior: "ask",
            reason: "命令参数涉及工作区外或敏感路径，或包含无法安全解析的 Shell 展开。",
          };
        }
        if (commandsHaveUnsafeOptions(commands)) {
          return {
            behavior: "ask",
            reason: "命令选项可能写入文件、执行其他程序或绕过工作区边界。",
          };
        }
        const safety = await assessCommandSafety(
          root,
          commands,
          permissionContext.mode,
          prepared.cwd,
          additionalRoots,
        );
        if (safety.lowRisk) {
          return { behavior: "allow", reason: safety.reason };
        }
        if (isCommandAllowed && (await isCommandAllowed(commands))) {
          return { behavior: "allow", reason: "命令前缀已获全局授权。" };
        }
        return { behavior: "ask", reason: safety.reason };
      },
    },
    execute: (input, context) => {
      const args = input as CommandToolInput;
      const command = requiredString(args, "command");
      const inputCwd = optionalString(args, "cwd") ?? ".";
      const timeoutMs = args.timeout_ms ?? DEFAULT_COMMAND_TIMEOUT_MS;
      return (async function* () {
        const root = await getCanonicalRoot();
        const allowOutsideWorkspace = canAccessOutsideWorkspace(context);
        const prepared = await prepareCommand(
          root,
          command,
          inputCwd,
          allowOutsideWorkspace,
          additionalRoots,
        );
        // Recheck resolved arguments at execution time in case a symlink changed after approval.
        if (!allowOutsideWorkspace) {
          const commands = parseCommandPrefixes(prepared.command);
          if (
            prepared.sensitiveDirectory ||
            !commands ||
            commands.some((entry) => entry[0] === "cd") ||
            commandsHaveSensitiveArguments(commands) ||
            !(await commandsHaveOnlyWorkspaceArguments(
              root,
              commands,
              prepared.cwd,
              additionalRoots,
            ))
          ) {
            throw new Error("命令路径边界已变化或无法确认，请重新请求权限。");
          }
        }
        const options: CommandExecutionOptions = {
          command: prepared.command,
          cwd: prepared.cwd,
          displayCwd: toWorkspacePath(root, prepared.cwd),
          timeoutMs,
          ...(context.abortSignal ? { abortSignal: context.abortSignal } : {}),
          ...(commandOutputDirectory ? { outputDirectory: commandOutputDirectory } : {}),
        };
        for await (const value of executeWorkspaceCommand(options)) {
          if (typeof value === "string") {
            yield textToolResult(value, { status: "running", output: value });
          } else {
            yield textToolResult(commandResultText(value), value);
          }
        }
      })();
    },
  });
  if (fileMutations) {
    const execute = tool.executeRegistered.bind(tool);
    tool.executeRegistered = async (input, context, onUpdate, runtimeContext) => {
      const rootPath = await getCanonicalRoot();
      const prepared = await prepareCommand(
        rootPath,
        requiredString(input, "command"),
        optionalString(input, "cwd") ?? ".",
        canAccessOutsideWorkspace(context),
        additionalRoots,
      );
      return withCommandFileRemovals(
        {
          rootPath,
          additionalRoots,
          command: prepared.command,
          cwd: prepared.cwd,
          toolCallId: context.toolCallId,
          ...(context.abortSignal ? { signal: context.abortSignal } : {}),
        },
        fileMutations,
        () => execute(input, context, onUpdate, runtimeContext),
      );
    };
  }
  return tool;
}

/** Keeps command output readable while retaining execution metadata in details. */
function commandResultText(result: CommandResult): string {
  if (result.status === "timed-out" || result.status === "cancelled") return result.output;
  return result.exitCode === 0 && !result.signal
    ? result.output
    : `${result.output}\n\n命令未成功完成。`;
}

/** A command and its canonical execution directory, shared by permission checking and execution. */
interface PreparedCommand {
  command: string;
  cwd: string;
  sensitiveDirectory: boolean;
}

/**
 * Resolves cwd and a supported leading cd identically for permission checks and execution.
 *
 * @param root - Canonical workspace boundary.
 * @param command - Original Shell source; unsupported cd forms remain unchanged for user approval.
 * @param inputCwd - Initial directory relative to root, or an absolute directory.
 * @param allowOutsideWorkspace - Whether explicit approval or full access permits external directories.
 * @param additionalRoots - Canonical attached directories included in the workspace boundary.
 * @returns The command with a single static cd removed and both directory spellings checked.
 * @throws When either working directory is missing, not a directory or outside the permitted scope.
 */
async function prepareCommand(
  root: string,
  command: string,
  inputCwd: string,
  allowOutsideWorkspace = false,
  additionalRoots: readonly string[] = [],
): Promise<PreparedCommand> {
  let cwd = await resolveExistingToolPath(root, inputCwd, {
    label: "命令工作目录",
    allowOutsideWorkspace,
    additionalRoots,
  });
  if (!(await stat(cwd)).isDirectory()) throw new Error("命令工作目录不是目录。");
  let sensitiveDirectory = isSensitivePath(inputCwd) || isSensitivePath(cwd);
  const extracted = extractCommandDirectory(command);
  if (extracted) {
    cwd = await resolveExistingToolPath(root, resolve(cwd, extracted.directory), {
      label: "命令工作目录",
      allowOutsideWorkspace,
      additionalRoots,
    });
    if (!(await stat(cwd)).isDirectory()) throw new Error("命令工作目录不是目录。");
    sensitiveDirectory ||= isSensitivePath(extracted.directory) || isSensitivePath(cwd);
    command = extracted.command;
  }
  return { command, cwd, sensitiveDirectory };
}

function canAccessOutsideWorkspace(context: AgentToolExecutionContext): boolean {
  return context.permissionMode === "full-access" || context.userApproved === true;
}

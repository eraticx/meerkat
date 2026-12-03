import { homedir } from "node:os";
import { join, resolve } from "node:path";

import type { AgentPermissionMode } from "@meerkat/tool-execution";

import type { CommandPrefix } from "./command-permission.js";
import { hasMcpBootstrapCommand } from "./command-mcp-safety.js";
import { commandHasSensitiveArguments, isSensitivePath } from "./path-safety.js";
import { isWorkspacePath, resolvePotentialPath } from "./workspace-path.js";

const SAFE_READ_COMMANDS = new Set([
  "basename",
  "cat",
  "cmp",
  "comm",
  "cut",
  "diff",
  "dirname",
  "du",
  "file",
  "find",
  "grep",
  "head",
  "ls",
  "readlink",
  "realpath",
  "rg",
  "sort",
  "stat",
  "tail",
  "tr",
  "wc",
]);
const SAFE_MUTATION_COMMANDS = new Set(["mkdir", "touch"]);
const SAFE_GIT_OPERATIONS = new Set([
  "blame",
  "check-attr",
  "check-ignore",
  "describe",
  "diff",
  "diff-files",
  "diff-index",
  "diff-tree",
  "for-each-ref",
  "grep",
  "log",
  "ls-files",
  "ls-tree",
  "merge-base",
  "name-rev",
  "range-diff",
  "rev-list",
  "rev-parse",
  "shortlog",
  "show",
  "show-ref",
  "status",
  "version",
]);
const UNSAFE_FIND_ARGUMENTS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-fls",
  "-follow",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-ok",
  "-okdir",
]);
const UNSAFE_GIT_OPTIONS = new Set([
  "--ext-diff",
  "--no-index",
  "--open-files-in-pager",
  "--output",
  "--textconv",
]);
const UNSAFE_AWK_IDENTIFIER_PATTERN =
  /(^|[^A-Za-z0-9_])(?:ARGV|builtin|extension|getline|system)(?=$|[^A-Za-z0-9_])/;
const SAFE_PNPM_QUERY_OPERATIONS = new Set(["la", "list", "ll", "ls", "why"]);
const PNPM_OPTIONS_WITH_VALUE = new Set([
  "--config-dir",
  "--dir",
  "--filter",
  "--filter-prod",
  "--reporter",
  "--workspace-concurrency",
  "-C",
  "-F",
]);
const PNPM_FLAG_OPTIONS = new Set([
  "--aggregate-output",
  "--no-bail",
  "--offline",
  "--parallel",
  "--prefer-offline",
  "--recursive",
  "--silent",
  "--stream",
  "--workspace-root",
  "-r",
  "-w",
]);
const REMOTE_RESOURCE_PATTERN = /(?:^|=)[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const TEMP_SCRIPT_PATH_PATTERN =
  /(?:\/private)?\/tmp\/[^\s'"`;|&<>]+\.(?:mjs|jms|cjs|js|ts|py|rb|pl|sh|bash|zsh|ps1)(?=$|[\s'"`;|&<>])/i;
const TEMP_SCRIPT_WRITE_PATTERN =
  /(?:\b(?:cat|echo|printf)\b[^\n;]*>\s*|\btee\b[^\n;]*\s)(?:\/private)?\/tmp\/[^\s'"`;|&<>]+\.(?:mjs|jms|cjs|js|ts|py|rb|pl|sh|bash|zsh|ps1)(?=$|[\s'"`;|&<>])/i;
const TEMP_SCRIPT_EXECUTION_PATTERN =
  /(?:^|[\s;&|])(?:node|nodejs|bun|deno|python|python3|ruby|perl|bash|sh|zsh)\s+(?:\/private)?\/tmp\/[^\s'"`;|&<>]+\.(?:mjs|jms|cjs|js|ts|py|rb|pl|sh|bash|zsh|ps1)(?=$|[\s'"`;|&<>])/i;
const TEMP_SCRIPT_DIRECT_EXECUTION_PATTERN =
  /(?:^|[;&|]\s*)(?:\/private)?\/tmp\/[^\s'"`;|&<>]+\.(?:mjs|jms|cjs|js|ts|py|rb|pl|sh|bash|zsh|ps1)(?=$|[\s'"`;|&<>])/i;
const CREDENTIAL_PATTERN =
  /(?:YUNXIAO_ACCESS_TOKEN|AWS_SECRET_ACCESS_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GOOGLE_API_KEY|Authorization\s*[:=]|Bearer\s+[A-Za-z0-9._-]+)/i;

/** Result of evaluating parsed commands against the built-in automatic-approval policy. */
export interface CommandSafetyAssessment {
  readonly lowRisk: boolean;
  readonly reason: string;
}

/**
 * Rejects command shapes that must remain blocked even in full-access mode.
 *
 * @param command - Raw shell source supplied to the command tool.
 * @returns A safe user-facing denial reason, or null when no hard boundary is hit.
 */
export function forbiddenCommandReason(command: string): string | null {
  if (CREDENTIAL_PATTERN.test(command)) {
    return "命令包含凭证或授权头，禁止通过 Shell 传递。";
  }
  if (hasMcpBootstrapCommand(command)) {
    return "MCP 必须通过 Backend 的 MCP 客户端连接，禁止通过 Shell 手动启动或模拟。";
  }
  if (TEMP_SCRIPT_WRITE_PATTERN.test(command)) {
    return "禁止在系统临时目录创建并执行未经验证的脚本。";
  }
  if (
    TEMP_SCRIPT_EXECUTION_PATTERN.test(command) ||
    TEMP_SCRIPT_DIRECT_EXECUTION_PATTERN.test(command)
  ) {
    return "禁止执行系统临时目录中的脚本。";
  }
  if (TEMP_SCRIPT_PATH_PATTERN.test(command)) {
    return "禁止通过 Shell 操作系统临时目录中的脚本。";
  }
  return null;
}

/**
 * Evaluates whether every command is a built-in low-risk operation confined to the workspace.
 *
 * @param rootPath - Canonical workspace root used as the access boundary.
 * @param commands - Safely parsed simple commands from one Shell request.
 * @param permissionMode - Active Session permission preset.
 * @param cwd - Canonical execution directory used to resolve relative arguments; defaults to root.
 * @param additionalRoots - Canonical attached roots accepted for command path arguments.
 * @returns A low-risk decision and the reason surfaced when confirmation is required.
 */
export async function assessCommandSafety(
  rootPath: string,
  commands: readonly CommandPrefix[],
  permissionMode: AgentPermissionMode,
  cwd = rootPath,
  additionalRoots: readonly string[] = [],
): Promise<CommandSafetyAssessment> {
  for (const command of commands) {
    const executable = command[0];
    if (executable === "pwd" && command.length === 1) continue;
    const isSafeRead =
      executable !== undefined &&
      (SAFE_READ_COMMANDS.has(executable) ||
        isRecognizedSedReadCommand(command) ||
        isRecognizedAwkReadCommand(command) ||
        isRecognizedGitReadCommand(command));
    const isSafeMutation =
      permissionMode === "auto-approve" &&
      executable !== undefined &&
      SAFE_MUTATION_COMMANDS.has(executable);
    const isSafePnpmCommand = permissionMode === "auto-approve" && isRecognizedPnpmCommand(command);
    if (command.some((argument) => REMOTE_RESOURCE_PATTERN.test(argument))) {
      return { lowRisk: false, reason: "命令包含显式网络资源。" };
    }
    if (!isSafeRead && !isSafeMutation && !isSafePnpmCommand) {
      return { lowRisk: false, reason: unrecognizedCommandReason(executable) };
    }
    if (hasUnsafeAutomaticApprovalOption(command)) {
      return {
        lowRisk: false,
        reason: "命令选项可能写入文件、执行其他程序或绕过工作区边界。",
      };
    }
    if (commandHasSensitiveArguments(command)) {
      return { lowRisk: false, reason: "命令参数涉及敏感文件。" };
    }
    if (!(await commandHasOnlyWorkspaceArguments(rootPath, command, cwd, additionalRoots))) {
      return {
        lowRisk: false,
        reason: "命令参数涉及工作区外或敏感路径，或包含无法安全解析的 Shell 展开。",
      };
    }
  }
  return commands.length > 0
    ? { lowRisk: true, reason: "命令已通过本地低风险检查。" }
    : { lowRisk: false, reason: "命令为空。" };
}

/**
 * Recognizes only numeric line printing with `sed -n`; trailing options and extra scripts are unsafe.
 * File arguments still require workspace and sensitive-path checks before automatic approval.
 */
function isRecognizedSedReadCommand(command: CommandPrefix): boolean {
  return (
    process.platform !== "win32" &&
    command[0] === "sed" &&
    command[1] === "-n" &&
    /^[1-9][0-9]*(?:,[1-9][0-9]*)?p$/u.test(command[2] ?? "") &&
    command.length > 3 &&
    command.slice(3).every((argument) => argument.length > 0 && !argument.startsWith("-"))
  );
}

/** Uses fixed reasons so command names, private paths and arguments never enter approval diagnostics. */
function unrecognizedCommandReason(executable: string | undefined): string {
  switch (executable) {
    case "sed":
      return "sed 仅自动审批 POSIX Shell 中的数字行号打印（-n '起始行[,结束行]p' 文件）；其他脚本或选项需要确认。";
    case "cd":
      return "仅支持单个静态 cd 目录 && 简单命令；其他目录切换请使用 cwd 参数。";
    case "pnpm":
      return "此 pnpm 操作不属于只读依赖查询，运行脚本或变更依赖需要确认。";
    case "git":
      return "此 Git 子命令或参数组合不属于已识别的只读操作。";
    case "awk":
      return "此 awk 脚本或选项不属于已识别的只读子集。";
    default:
      return "命令未被识别为低风险本地操作；文件读取和搜索请优先使用 read、grep、find、ls。";
  }
}

/** Recognizes Git operations that inspect repository state without intentionally changing it. */
function isRecognizedGitReadCommand(command: CommandPrefix): boolean {
  if (command[0] !== "git") return false;
  const operationIndex = command[1] === "--no-pager" ? 2 : 1;
  const operation = command[operationIndex];
  return operation !== undefined && SAFE_GIT_OPERATIONS.has(operation);
}

/** Allows inline awk readers while rejecting features that can access external files or processes. */
function isRecognizedAwkReadCommand(command: CommandPrefix): boolean {
  if (command[0] !== "awk") return false;
  const programIndex = findAwkProgramIndex(command);
  const program = programIndex === null ? undefined : command[programIndex];
  if (!program) return false;

  const source = stripAwkStringLiterals(program.replace(/\\\r?\n/g, ""));
  return (
    source !== null &&
    !UNSAFE_AWK_IDENTIFIER_PATTERN.test(source) &&
    !source.includes("@") &&
    !hasStandaloneAwkPipe(source) &&
    !hasAwkOutputRedirection(source)
  );
}

function findAwkProgramIndex(command: CommandPrefix): number | null {
  let index = 1;
  while (index < command.length) {
    const token = command[index];
    if (!token) return null;
    if (token === "--") return index + 1 < command.length ? index + 1 : null;
    if (token === "-F" || token === "-v") {
      index += 2;
      continue;
    }
    if (token.startsWith("-F") && token.length > 2) {
      index += 1;
      continue;
    }
    if (token.startsWith("-")) return null;
    return index;
  }
  return null;
}

function stripAwkStringLiterals(program: string): string | null {
  let source = "";
  let inString = false;
  let escaped = false;
  for (const character of program) {
    if (!inString) {
      if (character === '"') {
        inString = true;
        source += " ";
      } else {
        source += character;
      }
      continue;
    }

    source += character === "\n" ? "\n" : " ";
    if (escaped) escaped = false;
    else if (character === "\\") escaped = true;
    else if (character === '"') inString = false;
  }
  return inString ? null : source;
}

function hasStandaloneAwkPipe(program: string): boolean {
  return /(^|[^|])\|(?:[^|]|$)/.test(program);
}

function hasAwkOutputRedirection(program: string): boolean {
  return /(^|[^>])>(?:[^=]|$)/.test(program);
}

/**
 * Recognizes read-only package queries like list or why.
 * Package scripts and executable executions require explicit approval or configured rules.
 */
function isRecognizedPnpmCommand(command: CommandPrefix): boolean {
  if (command[0] !== "pnpm") return false;
  const operationIndex = findPnpmOperationIndex(command);
  if (operationIndex === null) return false;
  const operation = command[operationIndex];
  return operation !== undefined && SAFE_PNPM_QUERY_OPERATIONS.has(operation);
}

/** 判定命令序列中是否包含显式网络资源或网络工具。 */
export function commandsHaveRemoteResource(commands: readonly CommandPrefix[]): boolean {
  for (const command of commands) {
    const executable = command[0];
    if (executable === "curl" || executable === "wget" || executable === "fetch") return true;
    for (const argument of command) {
      if (REMOTE_RESOURCE_PATTERN.test(argument)) return true;
    }
  }
  return false;
}

/** 判定命令序列中是否包含绕过边界或执行其他程序的危险选项。 */
export function commandsHaveUnsafeOptions(commands: readonly CommandPrefix[]): boolean {
  for (const command of commands) {
    if (hasUnsafeAutomaticApprovalOption(command)) return true;
  }
  return false;
}

function findPnpmOperationIndex(command: CommandPrefix): number | null {
  let index = 1;
  while (index < command.length) {
    const token = command[index];
    if (!token?.startsWith("-")) return index;
    if (token === "--") return index + 1 < command.length ? index + 1 : null;
    const optionName = token.split("=", 1)[0];
    if (optionName && PNPM_OPTIONS_WITH_VALUE.has(optionName)) {
      index += token.includes("=") ? 1 : 2;
      continue;
    }
    if (!optionName || !PNPM_FLAG_OPTIONS.has(optionName)) return null;
    index += 1;
  }
  return null;
}

/**
 * Conservatively checks path-like arguments before reusing a persisted command permission.
 *
 * @param rootPath - Canonical workspace root used as the access boundary.
 * @param commands - Safely parsed simple commands from one Shell request.
 * @param cwd - Canonical execution directory used to resolve relative arguments; defaults to root.
 * @param additionalRoots - Canonical attached roots accepted for command path arguments.
 * @returns False for external or sensitive targets, unresolved expansions and unsafe inline options.
 */
export async function commandsHaveOnlyWorkspaceArguments(
  rootPath: string,
  commands: readonly CommandPrefix[],
  cwd = rootPath,
  additionalRoots: readonly string[] = [],
): Promise<boolean> {
  for (const command of commands) {
    if (!(await commandHasOnlyWorkspaceArguments(rootPath, command, cwd, additionalRoots)))
      return false;
  }
  return commands.length > 0;
}

async function commandHasOnlyWorkspaceArguments(
  rootPath: string,
  command: CommandPrefix,
  cwd: string,
  additionalRoots: readonly string[],
): Promise<boolean> {
  let optionsEnded = false;
  for (const argument of command.slice(1)) {
    if (!optionsEnded && argument === "--") {
      optionsEnded = true;
      continue;
    }
    if (!optionsEnded && argument.startsWith("-")) {
      const equalsIndex = argument.indexOf("=");
      if (equalsIndex >= 0) {
        const optionValue = argument.slice(equalsIndex + 1);
        if (
          optionValue &&
          !(await isWorkspaceArgument(rootPath, optionValue, cwd, additionalRoots))
        )
          return false;
      } else if (hasUnsafeInlineOptionValue(argument)) {
        return false;
      }
      continue;
    }
    if (!(await isWorkspaceArgument(rootPath, argument, cwd, additionalRoots))) return false;
  }
  return true;
}

async function isWorkspaceArgument(
  rootPath: string,
  argument: string,
  cwd: string,
  additionalRoots: readonly string[],
): Promise<boolean> {
  if (REMOTE_RESOURCE_PATTERN.test(argument)) return false;
  const expanded = expandStaticShellPath(argument);
  if (expanded === null) return false;
  try {
    const path = resolve(cwd, expanded);
    return (
      (await isWorkspacePath(rootPath, path, additionalRoots)) &&
      !isSensitivePath(await resolvePotentialPath(path))
    );
  } catch {
    return false;
  }
}

function hasUnsafeAutomaticApprovalOption(command: CommandPrefix): boolean {
  switch (command[0]) {
    case "du":
      return commandUsesOption(command, "L", new Set(["--dereference"]));
    case "file":
      return commandUsesOption(command, "f", new Set(["--files-from"]));
    case "find":
      return (
        commandUsesOption(command, "L", new Set(["--dereference"])) ||
        command.some((argument) => UNSAFE_FIND_ARGUMENTS.has(argument))
      );
    case "git":
      return (
        commandUsesOption(command, "", UNSAFE_GIT_OPTIONS) ||
        (gitOperation(command) === "grep" &&
          commandUsesOption(command, "O", new Set(["--open-files-in-pager"])))
      );
    case "grep":
      return commandUsesOption(command, "R", new Set(["--dereference-recursive"]));
    case "ls":
      return commandUsesOption(command, "L", new Set(["--dereference"]));
    case "rg":
      return commandUsesOption(command, "L", new Set(["--follow", "--hostname-bin", "--pre"]));
    case "sort":
      return commandUsesOption(
        command,
        "o",
        new Set(["--compress-program", "--files0-from", "--output"]),
      );
    case "pnpm":
      return commandUsesOption(command, "g", new Set(["--global", "--global-dir"]));
    case "wc":
      return commandUsesOption(command, "", new Set(["--files0-from"]));
    default:
      return false;
  }
}

function gitOperation(command: CommandPrefix): string | undefined {
  return command[command[1] === "--no-pager" ? 2 : 1];
}

function commandUsesOption(
  command: CommandPrefix,
  shortOptions: string,
  longOptions: ReadonlySet<string>,
): boolean {
  for (const argument of command.slice(1)) {
    if (argument === "--") return false;
    if (argument.startsWith("--")) {
      const optionName = argument.split("=", 1)[0];
      if (optionName && longOptions.has(optionName)) return true;
      continue;
    }
    if (argument.startsWith("-") && [...shortOptions].some((option) => argument.includes(option))) {
      return true;
    }
  }
  return false;
}

function expandStaticShellPath(value: string): string | null {
  if (hasShellExpansion(value)) return null;
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return join(homedir(), value.slice(2));
  }
  if (value.startsWith("~")) return null;
  return value;
}

function hasShellExpansion(value: string): boolean {
  return process.platform === "win32" && /%[^%]+%|![^!]+!/.test(value);
}

function hasUnsafeInlineOptionValue(value: string): boolean {
  return (
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("~") ||
    value.includes("..") ||
    hasShellExpansion(value)
  );
}

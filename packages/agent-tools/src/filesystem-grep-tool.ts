import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import {
  createRegisteredTool,
  textToolResult,
  type AgentTool,
  type AgentToolExecutionContext,
} from "@meerkat/tool-execution";

import { createCommandEnvironment } from "./command-environment.js";
import { searchCountFiles } from "./filesystem-grep-count.js";
import {
  DEFAULT_SENSITIVE_GLOBS,
  isSensitiveGlob,
  isSensitivePath,
  SENSITIVE_PATH_REASON,
} from "./path-safety.js";
import { getRipgrepPath } from "./ripgrep.js";
import {
  booleanProperty,
  integerProperty,
  objectSchema,
  optionalString,
  requiredNonEmptyText,
  stringProperty,
} from "./tool-input.js";
import { isWorkspacePath, resolveExistingToolPath, toWorkspacePath } from "./workspace-path.js";

const DEFAULT_MATCH_LIMIT = 100;
const MAX_MATCH_LIMIT = 1_000;
const MAX_LINE_LENGTH = 500;
// 2048 字节大于 500 个 UTF-16 字符的最大 UTF-8 长度（1500 字节），避免误截断短行，
// 同时确保被 ripgrep 截断的长行在解码后仍超过 MAX_LINE_LENGTH，从而稳定触发 linesTruncated。
const MAX_RIPGREP_COLUMNS = 2_048;
const MAX_RESULT_BYTES = 50 * 1024;
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_ERROR_BYTES = 8 * 1024;
const NO_MATCHES_MESSAGE =
  "当前目标及过滤、忽略规则下未找到匹配；这不代表整个工作区不存在相关实现。必要时核对 path/glob，或读取已知目标文件。";

/** Pi 校验后的可选搜索设置；路径与 pattern 业务语义仍由工具处理。 */
type GrepToolInput = Partial<
  Pick<SearchFilesOptions, "ignoreCase" | "literal" | "context" | "limit">
> & { mode?: "matches" | "count" };

interface GrepContextLine {
  line: number;
  text: string;
}

interface GrepMatch {
  path: string;
  line: number;
  text: string;
  context?: readonly GrepContextLine[];
}

/** 搜索流中的匹配行与上下文行事件。 */
interface RipgrepLineEvent {
  type: "match" | "context";
  path: string;
  line: number;
  text: string;
  lineTruncated: boolean;
}

interface GrepSearchResult {
  results: GrepMatch[];
  truncated: boolean;
  matchLimitReached: boolean;
  byteLimitReached: boolean;
  linesTruncated: boolean;
}

/**
 * Creates a content-search tool using Pi's grep parameters plus Meerkat's count mode.
 * Empty-result notices describe search scope; byte-limited results must not imply no matches.
 *
 * @param getCanonicalRoot - Resolves the canonical workspace root.
 * @param additionalRoots - Canonical attached directories included in the workspace boundary.
 * @returns A workspace-aware grep tool backed only by the application-managed ripgrep binary.
 */
export function createFileGrepTool(
  getCanonicalRoot: () => Promise<string>,
  additionalRoots: readonly string[] = [],
): AgentTool {
  return createRegisteredTool({
    name: "grep",
    description:
      "搜索文件内容并返回相对路径、行号和匹配行。支持 glob、大小写、字面量、上下文和结果上限；遵守 .gitignore。需要按文件统计匹配数量时将 mode 设置为 count。",
    promptSnippet: "Search file contents for patterns (respects .gitignore)",
    promptGuidelines: [
      "grep 使用 pattern/path/glob/ignoreCase/literal/context/limit；mode=count 返回按文件统计的匹配数量。",
      "已知业务范围时限定 path；同一范围的相关关键词可合并到一次正则搜索（literal=false），不同范围的独立搜索可同轮发出。按需设置 context 和 limit，命中后用 read 读取完整的相关逻辑，不反复扩大到无关目录。",
      "搜索遵守忽略规则，glob 只过滤目标范围，空结果不证明整个工作区不存在实现。查依赖时先确认所属包及安装入口，再将 path 指向包目录或源码文件；不要遍历整个 node_modules 或猜测 pnpm 内部版本目录。路径不存在时回到所属包做定向发现，已知文件可直接 read。",
      "truncated、matchLimitReached、byteLimitReached 或 linesTruncated 为 true 时结果不完整，应缩小范围、减少 context 或定向补读。count 模式截断时 totalMatches 仅为已扫描匹配数。",
    ],
    inputSchema: objectSchema(
      {
        pattern: stringProperty("搜索模式，可以是正则表达式或字面文本。"),
        path: stringProperty(
          "实际搜索目录或文件，默认为工作区根目录；依赖查询指定已确认的包目录或文件。",
        ),
        glob: stringProperty('目标范围内的文件过滤 glob，例如 "*.ts" 或 "**/*.spec.ts"。'),
        ignoreCase: booleanProperty("是否忽略大小写，默认为 false。"),
        literal: booleanProperty("是否将 pattern 作为字面文本，默认为 false。"),
        context: integerProperty("匹配行前后返回的上下文行数，默认为 0。", 0, 100),
        limit: integerProperty("最多返回的匹配数；count 模式下为文件数。", 1, MAX_MATCH_LIMIT),
        mode: {
          type: "string",
          enum: ["matches", "count"],
          description: "matches 返回匹配行，count 返回按文件统计及已扫描匹配总数；默认为 matches。",
        },
      },
      ["pattern"],
    ),
    permission: {
      kind: "read",
      check: async (input: unknown) => {
        const root = await getCanonicalRoot();
        const inputPath = optionalString(input, "path") ?? ".";
        const glob = optionalString(input, "glob");
        const resolvedPath = resolve(root, inputPath);
        if (!(await isWorkspacePath(root, inputPath, additionalRoots))) {
          return { behavior: "ask" as const, reason: "目标路径位于工作区外。" };
        }
        if (
          isSensitivePath(inputPath) ||
          isSensitivePath(resolvedPath) ||
          (glob && isSensitiveGlob(glob))
        ) {
          return { behavior: "ask" as const, reason: SENSITIVE_PATH_REASON };
        }
        return { behavior: "allow" as const };
      },
    },
    execute: async (input, execution) => {
      const args = input as GrepToolInput;
      const root = await getCanonicalRoot();
      const pattern = requiredNonEmptyText(args, "pattern");
      const inputPath = optionalString(args, "path") ?? ".";
      const glob = optionalString(args, "glob");
      const ignoreCase = args.ignoreCase ?? false;
      const literal = args.literal ?? false;
      const context = args.context ?? 0;
      const limit = args.limit ?? DEFAULT_MATCH_LIMIT;
      const mode = args.mode ?? "matches";
      const allowSensitive = canAccessOutsideWorkspace(execution);
      const target = await resolveExistingToolPath(root, inputPath, {
        label: "搜索路径",
        allowOutsideWorkspace: allowSensitive,
        additionalRoots,
      });
      const excludeGlobs = allowSensitive ? [] : DEFAULT_SENSITIVE_GLOBS;

      if (mode === "count") {
        const countResult = await searchCountFiles({
          target,
          pattern,
          glob,
          ignoreCase,
          literal,
          limit,
          abortSignal: execution.abortSignal,
          excludeGlobs,
        });
        const details = {
          mode: "count",
          pattern,
          path: toWorkspacePath(root, target),
          glob: glob ?? null,
          ignoreCase,
          literal,
          limit,
          totalMatches: countResult.totalMatches,
          results: countResult.results.map((item) => ({
            path: toWorkspacePath(root, item.path),
            count: item.count,
          })),
          truncated: countResult.truncated,
          ...(countResult.results.length === 0 ? { message: NO_MATCHES_MESSAGE } : {}),
        };
        const lines = details.results.map((item) => `${item.path}: ${String(item.count)}`);
        if (details.results.length) lines.push(`已扫描匹配总数：${String(details.totalMatches)}`);
        else
          lines.push(
            `${details.message} 搜索范围：${details.path}${glob ? `；文件过滤：${glob}` : ""}`,
          );
        if (details.truncated) lines.push("结果已截断；总数仅包含已扫描的匹配。");
        return textToolResult(lines.join("\n"), details);
      }

      const search = await searchFiles({
        target,
        pattern,
        glob,
        ignoreCase,
        literal,
        context,
        limit,
        abortSignal: execution.abortSignal,
        excludeGlobs,
      });
      const details = {
        mode: "matches",
        pattern,
        path: toWorkspacePath(root, target),
        glob: glob ?? null,
        ignoreCase,
        literal,
        context,
        limit,
        results: search.results.map((match) => ({
          ...match,
          path: toWorkspacePath(root, match.path),
        })),
        matches: search.results.length,
        truncated: search.truncated,
        matchLimitReached: search.matchLimitReached,
        byteLimitReached: search.byteLimitReached,
        linesTruncated: search.linesTruncated,
        ...(search.results.length === 0
          ? {
              message: search.byteLimitReached
                ? "已找到匹配，但结果因输出字节上限被省略；请减少 context、缩小范围或用 read 定向读取。"
                : NO_MATCHES_MESSAGE,
            }
          : {}),
      };
      const lines = details.results.map((match) =>
        [
          `${match.path}:${String(match.line)}: ${match.text}`,
          ...(match.context ?? []).map((line) => `  ${String(line.line)}: ${line.text}`),
        ].join("\n"),
      );
      if (details.results.length === 0)
        lines.push(
          `${details.message} 搜索范围：${details.path}${glob ? `；文件过滤：${glob}` : ""}`,
        );
      if (details.matchLimitReached) lines.push("匹配数量已达上限，结果不完整。");
      if (details.byteLimitReached) lines.push("输出字节已达上限，结果不完整。");
      if (details.linesTruncated) lines.push("部分行已截断。");
      return textToolResult(lines.join("\n"), details);
    },
  });
}

interface SearchFilesOptions {
  target: string;
  pattern: string;
  glob: string | undefined;
  ignoreCase: boolean;
  literal: boolean;
  context: number;
  limit: number;
  abortSignal: AbortSignal | undefined;
  excludeGlobs: readonly string[];
}

async function searchFiles(options: SearchFilesOptions): Promise<GrepSearchResult> {
  options.abortSignal?.throwIfAborted();
  const targetStats = await stat(options.target);
  if (!targetStats.isDirectory() && !targetStats.isFile()) {
    throw new Error("搜索目标不是文件或目录。");
  }
  const cwd = targetStats.isDirectory() ? options.target : dirname(options.target);
  const searchPath = targetStats.isDirectory() ? "." : basename(options.target);
  const search = await searchWithRipgrep(cwd, searchPath, options);
  const bounded = boundResults(search.results);
  return {
    results: bounded.results,
    truncated: search.matchLimitReached || bounded.truncated || search.oversizedLineSkipped,
    matchLimitReached: search.matchLimitReached,
    byteLimitReached: bounded.truncated,
    linesTruncated: search.linesTruncated,
  };
}

/**
 * 从 ripgrep 非 JSON 行流收集匹配区段，在源头通过 `--max-columns` 截断超长行；
 * 达到匹配上限后仅继续接收最后一个区段的尾部上下文行。
 */
async function searchWithRipgrep(
  cwd: string,
  searchPath: string,
  options: SearchFilesOptions,
): Promise<
  Pick<GrepSearchResult, "results" | "matchLimitReached" | "linesTruncated"> & {
    oversizedLineSkipped: boolean;
  }
> {
  const environment = await createCommandEnvironment(process.env);
  options.abortSignal?.throwIfAborted();
  const arguments_ = [
    "--no-config",
    "--null",
    "--with-filename",
    "--line-number",
    "--color=never",
    "--hidden",
    "--no-messages",
    `--max-columns=${String(MAX_RIPGREP_COLUMNS)}`,
    "--max-columns-preview",
    "--no-context-separator",
    ...(options.ignoreCase ? ["--ignore-case"] : []),
    ...(options.literal ? ["--fixed-strings"] : []),
    ...(options.context > 0 ? [`--context=${String(options.context)}`] : []),
    ...(options.glob ? [`--glob=${options.glob}`] : []),
    ...options.excludeGlobs.map((glob) => `--glob=${glob}`),
    "--glob=!**/.git/**",
    "--",
    options.pattern,
    searchPath,
  ];

  return new Promise((resolvePromise, rejectPromise) => {
    let child: ChildProcess;
    try {
      child = spawn(getRipgrepPath(), arguments_, {
        cwd,
        env: environment,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      rejectPromise(error);
      return;
    }

    const results: GrepMatch[] = [];
    const contextByFile = new Map<string, Map<number, string>>();
    let settled = false;
    let stopped = false;
    let matchLimitReached = false;
    let linesTruncated = false;
    let oversizedLineSkipped = false;
    let discardingOversizedLine = false;
    let stdout = "";
    let stderr = "";

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    const cleanup = () => options.abortSignal?.removeEventListener("abort", onAbort);
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise({
        results: addContext(results, contextByFile, options.context),
        matchLimitReached,
        linesTruncated,
        oversizedLineSkipped,
      });
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(toError(error));
    };
    const stop = () => {
      stopped = true;
      if (!child.killed) child.kill();
    };
    const onAbort = () => stop();
    const processRecord = (record: string) => {
      const event = parseRipgrepLine(cwd, record);
      if (!event || (options.excludeGlobs.length > 0 && isSensitivePath(event.path))) return;
      let lastMatch = results.at(-1);
      if (
        matchLimitReached &&
        lastMatch &&
        (event.path !== lastMatch.path || event.line > lastMatch.line + options.context)
      ) {
        stop();
        return;
      }
      if (options.context > 0) {
        const lines = contextByFile.get(event.path) ?? new Map<number, string>();
        // 匹配行也为相邻匹配提供上下文，只有 match 事件计入结果数量。
        lines.set(event.line, event.text);
        contextByFile.set(event.path, lines);
      }
      if (event.lineTruncated) linesTruncated = true;
      if (event.type === "match" && !matchLimitReached) {
        lastMatch = { path: event.path, line: event.line, text: event.text };
        results.push(lastMatch);
        matchLimitReached = results.length >= options.limit;
      }
      // 达到匹配上限后，仍需补齐最后一条匹配的后 context 行。
      if (matchLimitReached && lastMatch && event.line >= lastMatch.line + options.context) {
        stop();
      }
    };

    if (options.abortSignal?.aborted) onAbort();
    else options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", fail);
    child.stderr?.on("data", (chunk: string) => {
      if (Buffer.byteLength(stderr, "utf8") < MAX_ERROR_BYTES) {
        stderr = Buffer.from(`${stderr}${chunk}`, "utf8").subarray(0, MAX_ERROR_BYTES).toString();
      }
    });
    child.stdout?.on("data", (chunk: string) => {
      if (stopped) return;
      let pending = chunk;
      if (discardingOversizedLine) {
        const skippedNewline = pending.indexOf("\n");
        if (skippedNewline < 0) return;
        discardingOversizedLine = false;
        pending = pending.slice(skippedNewline + 1);
      }
      stdout += pending;
      let newline = stdout.indexOf("\n");
      while (newline >= 0) {
        const record = stdout.slice(0, newline);
        stdout = stdout.slice(newline + 1);
        if (Buffer.byteLength(record, "utf8") > MAX_RECORD_BYTES) {
          linesTruncated = true;
          oversizedLineSkipped = true;
        } else {
          processRecord(record);
          if (stopped) return;
        }
        newline = stdout.indexOf("\n");
      }
      if (Buffer.byteLength(stdout, "utf8") > MAX_RECORD_BYTES) {
        stdout = "";
        discardingOversizedLine = true;
        linesTruncated = true;
        oversizedLineSkipped = true;
      }
    });
    child.on("close", (code) => {
      if (options.abortSignal?.aborted) {
        fail(options.abortSignal.reason ?? new Error("grep 已取消。"));
        return;
      }
      if (!stopped && !discardingOversizedLine && stdout.length > 0) {
        if (Buffer.byteLength(stdout, "utf8") > MAX_RECORD_BYTES) {
          linesTruncated = true;
          oversizedLineSkipped = true;
        } else {
          processRecord(stdout);
        }
        stdout = "";
      }
      if (matchLimitReached) {
        finish();
        return;
      }
      if (code === 2 && isInvalidPattern(stderr)) {
        fail(new Error(stderr.trim() || "pattern 不是有效的 ripgrep 正则表达式。"));
        return;
      }
      if (code !== 0 && code !== 1) {
        fail(new Error(stderr.trim() || `ripgrep 执行失败，退出码 ${String(code)}。`));
        return;
      }
      finish();
    });
  });
}

/**
 * 解析 ripgrep `--null --with-filename --line-number` 输出的单行记录（`path\0line[:|-]text`）。
 * 忽略空行及二进制匹配提示等非结构化输出，避免单个异常文件导致整次搜索失败。
 */
function parseRipgrepLine(cwd: string, record: string): RipgrepLineEvent | null {
  if (!record) return null;
  const pathEnd = record.indexOf("\0");
  if (pathEnd <= 0) return null;
  const rawPath = record.slice(0, pathEnd);
  const rest = record.slice(pathEnd + 1);
  const header = /^([1-9]\d*)([:-])/u.exec(rest);
  if (!header) return null;
  const line = Number(header[1]);
  if (!Number.isSafeInteger(line) || line < 1) return null;
  const type = header[2] === ":" ? "match" : "context";
  const rawText = rest.slice(header[0].length).replace(/\r$/u, "");
  const truncated = truncateLine(rawText);
  return {
    type,
    path: resolve(cwd, rawPath),
    line,
    text: truncated.text,
    lineTruncated: truncated.truncated,
  };
}

/** 仅从搜索流已收集的行组装每条匹配的上下文，重叠区段按文件及行号共享。 */
function addContext(
  matches: readonly GrepMatch[],
  contextByFile: ReadonlyMap<string, ReadonlyMap<number, string>>,
  contextLines: number,
): GrepMatch[] {
  if (contextLines === 0) return [...matches];
  return matches.map((match) => {
    const lines = contextByFile.get(match.path);
    const context: GrepContextLine[] = [];
    const first = Math.max(1, match.line - contextLines);
    const last = match.line + contextLines;
    for (let line = first; line <= last; line += 1) {
      if (line === match.line) continue;
      const text = lines?.get(line);
      if (text !== undefined) context.push({ line, text });
    }
    return context.length > 0 ? { ...match, context } : match;
  });
}

function boundResults(results: readonly GrepMatch[]): { results: GrepMatch[]; truncated: boolean } {
  const bounded: GrepMatch[] = [];
  let bytes = 0;
  for (const result of results) {
    const nextBytes = Buffer.byteLength(JSON.stringify(result), "utf8") + 1;
    if (bytes + nextBytes > MAX_RESULT_BYTES) return { results: bounded, truncated: true };
    bounded.push(result);
    bytes += nextBytes;
  }
  return { results: bounded, truncated: false };
}

function canAccessOutsideWorkspace(context: AgentToolExecutionContext): boolean {
  return context.permissionMode === "full-access" || context.userApproved === true;
}

function truncateLine(line: string): { text: string; truncated: boolean } {
  return line.length > MAX_LINE_LENGTH
    ? { text: `${line.slice(0, MAX_LINE_LENGTH)}... [truncated]`, truncated: true }
    : { text: line, truncated: false };
}

function isInvalidPattern(stderr: string): boolean {
  return stderr.includes("regex parse error") || stderr.includes("error parsing regex");
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

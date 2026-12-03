import { AsyncLocalStorage } from "node:async_hooks";
import { access, readFile, stat, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { extname } from "node:path";

import {
  createRegisteredToolDefinition,
  type AgentToolExecutionContext,
  type AgentTool,
  type NativeToolDefinition,
} from "@meerkat/tool-execution";

import { createFilePermission } from "./filesystem-discovery-permission.js";
import {
  canAccessOutsideWorkspace,
  createWritableParent,
  resolveWritableWorkspacePath,
} from "./filesystem-mutation.js";
import type {
  NativeFileToolFactories,
  NativeFileMutation,
  NativeFileMutationObserver,
} from "./filesystem-native-contracts.js";
import {
  MAX_READABLE_TEXT_FILE_BYTES,
  readTextFile,
  requireRegularFile,
  validateTextContent,
} from "./filesystem-text.js";
import { isSensitivePath } from "./path-safety.js";
import { optionalInteger } from "./tool-input.js";
import { resolveExistingWorkspacePath } from "./workspace-path.js";

interface Invocation {
  context: AgentToolExecutionContext;
  mutation?: Omit<NativeFileMutation, "toolCallId" | "toolName">;
}

/**
 * Registers Pi-native file definitions with workspace path and permission checks.
 * Backend supplies the factories; Pi retains matching, diffing and same-file mutation ordering.
 * The optional observer receives actual writes after Pi releases that queue, even on cancellation.
 * Additional canonical roots share the primary directory’s permission boundary.
 */
export function createNativeFileTools(
  rootPath: string,
  getCanonicalRoot: () => Promise<string>,
  factories: NativeFileToolFactories,
  onMutation?: NativeFileMutationObserver,
  additionalRoots: readonly string[] = [],
): { read: AgentTool; edit: AgentTool; write: AgentTool } {
  const invocations = new AsyncLocalStorage<Invocation>();
  const current = (): Invocation => {
    const invocation = invocations.getStore();
    if (!invocation) throw new Error("文件工具缺少执行上下文。");
    invocation.context.abortSignal?.throwIfAborted();
    return invocation;
  };

  // Recheck Pi's actual resolved path, including its read-path spelling recovery.
  const readablePath = async (path: string): Promise<string> => {
    const { context } = current();
    const file = await resolveExistingWorkspacePath(
      await getCanonicalRoot(),
      path,
      canAccessOutsideWorkspace(context),
      additionalRoots,
    );
    if (isSensitivePath(file) && !canAccessOutsideWorkspace(context)) {
      throw new Error("实际文件属于敏感路径，请使用其真实路径重新请求权限。");
    }
    const info = await stat(file);
    if (info.isDirectory()) throw new Error("目标是目录，请使用 ls 列出目录内容。");
    await requireRegularFile(file);
    return file;
  };

  const read = factories.read({
    access: async (path) => {
      const file = await readablePath(path);
      await access(file, constants.R_OK);
    },
    readFile: async (path) => {
      const file = await readablePath(path);
      const image = Boolean(await factories.detectImage(file));
      const maximum = image ? 15 * 1024 * 1024 : MAX_READABLE_TEXT_FILE_BYTES;
      if ((await stat(file)).size > maximum)
        throw new Error(image ? "图片超过 15 MiB 读取限制。" : "文本超过 5 MiB 读取限制。");
      const bytes = await readFile(file);
      if (bytes.length > maximum) throw new Error("文件在读取时超过大小限制。");
      if (!image) {
        if (extname(file).toLowerCase() === ".pdf" || bytes.subarray(0, 5).toString() === "%PDF-") {
          throw new Error("原生 read 不支持 PDF，请先通过适用工具提取文本或图片。");
        }
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (text.includes("\0")) throw new Error("read 不支持此二进制文件。");
      }
      return bytes;
    },
  });

  const commit = async (path: string, content: string, editing: boolean): Promise<void> => {
    const invocation = current();
    const root = await getCanonicalRoot();
    const allowOutside = canAccessOutsideWorkspace(invocation.context);
    const target = await resolveWritableWorkspacePath(root, path, allowOutside, additionalRoots);
    if (isSensitivePath(target.path) && !allowOutside) throw new Error("敏感文件需要单独授权。");
    const before =
      target.exists && (onMutation || !editing) ? await readTextFile(target.path) : null;
    const after =
      !editing && before?.startsWith("\uFEFF") && !content.startsWith("\uFEFF")
        ? `\uFEFF${content}`
        : content;
    validateTextContent(after);
    const output = target.exists
      ? target.path
      : await createWritableParent(root, target.path, allowOutside, additionalRoots);
    invocation.context.abortSignal?.throwIfAborted();
    await writeFile(output, after, { encoding: "utf8", flag: target.exists ? "w" : "wx" });
    if (onMutation && before !== after) invocation.mutation = { path: output, before, after };
  };

  const edit = factories.edit({
    access: async (path) => {
      await access(await readablePath(path), constants.R_OK | constants.W_OK);
    },
    readFile: async (path) => Buffer.from(await readTextFile(await readablePath(path)), "utf8"),
    writeFile: (path, content) => commit(path, content, true),
  });
  const write = factories.write({
    // Parent creation happens after size checks in commit.
    mkdir: async () => undefined,
    writeFile: (path, content) => commit(path, content, false),
  });

  const register = (definition: NativeToolDefinition, kind: "read" | "edit" | "write") => {
    const guidance =
      kind === "read"
        ? "read 只读取文件，目录使用 ls；支持文本和图片，不支持 PDF。文本最多 5 MiB，图片最多 15 MiB；仅需读取与任务有关的行，不要为了获得写权限读取全文。"
        : "文件编辑和写入限 200 KiB；write 明确替换全部内容。";
    const tool = createRegisteredToolDefinition(
      {
        ...definition,
        description: `${definition.description} ${guidance}`,
        promptGuidelines: [
          ...(definition.promptGuidelines ?? []),
          guidance,
          ...(kind === "read"
            ? [
                "已知多个相关文件及区段时，可在同一轮集中发出各自的 read，并控制累计输出。小文件可完整读取，大文件用 offset/limit 覆盖完整的相关逻辑，避免连续读取过小或重叠的片段。复用当前上下文中有效的内容；内容变化、关键区段缺失、截断、上下文压缩或证据矛盾时才补读。",
              ]
            : []),
        ],
      },
      {
        permission: createFilePermission(
          rootPath,
          kind === "read" ? "read" : "edit",
          additionalRoots,
        ),
      },
    );
    const execute = tool.executeRegistered.bind(tool);
    // Scope application authorization to Pi's injected operations without changing its public schema.
    tool.executeRegistered = (input, context, onUpdate, runtimeContext) => {
      context.abortSignal?.throwIfAborted();
      if (kind === "read") {
        optionalInteger(input, "offset", 1, Number.MAX_SAFE_INTEGER);
        optionalInteger(input, "limit", 1, Number.MAX_SAFE_INTEGER);
      }
      const invocation: Invocation = { context };
      return invocations.run(invocation, async () => {
        try {
          return await execute(input, context, onUpdate, runtimeContext);
        } finally {
          if (invocation.mutation && kind !== "read") {
            onMutation?.({
              ...invocation.mutation,
              toolCallId: context.toolCallId,
              toolName: kind,
            });
          }
        }
      });
    };
    return tool;
  };
  return {
    read: register(read, "read"),
    edit: register(edit, "edit"),
    write: register(write, "write"),
  };
}

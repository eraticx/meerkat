import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { GitWorktree } from "@meerkat/protocol";
import { ApiServiceError } from "../server/errors.js";

const execute = promisify(execFile);
const tails = new Map<string, Promise<void>>();

/** Runs bounded, noninteractive Git without a shell or inherited directory/index overrides. */
export async function runWorktreeGit(root: string, args: readonly string[]): Promise<string> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "Never",
  };
  delete env["GIT_DIR"];
  delete env["GIT_WORK_TREE"];
  delete env["GIT_COMMON_DIR"];
  delete env["GIT_INDEX_FILE"];
  const { stdout } = await execute("git", ["-C", root, ...args], {
    encoding: "utf8",
    env,
    timeout: 120_000,
    maxBuffer: 8 * 1_024 * 1_024,
  });
  return stdout;
}

/** Returns a canonical common Git directory only when root is a non-bare working-tree root. */
export async function worktreeRepository(root: string): Promise<string> {
  try {
    const top = await realpath(
      (await runWorktreeGit(root, ["rev-parse", "--show-toplevel"])).replace(/\r?\n$/, ""),
    );
    if (top !== (await realpath(root))) throw new Error("subdirectory");
    return await realpath(
      resolve(
        root,
        (await runWorktreeGit(root, ["rev-parse", "--git-common-dir"])).replace(/\r?\n$/, ""),
      ),
    );
  } catch {
    throw new ApiServiceError(
      "INVALID_REQUEST",
      "工作树管理需要可用的 Git 工作树根目录，请检查 Git 或重新关联项目目录。",
    );
  }
}

/** Discovers Git entries using NUL delimiters; invalid external entries remain visible but unavailable. */
export async function readGitWorktrees(root: string): Promise<GitWorktree[]> {
  const repository = await worktreeRepository(root);
  let output: string;
  try {
    output = await runWorktreeGit(root, ["worktree", "list", "--porcelain", "-z"]);
  } catch {
    throw new ApiServiceError("INVALID_REQUEST", "无法读取工作树，请检查 Git 后重试。");
  }
  const records = output.split("\0\0").filter(Boolean);
  return Promise.all(
    records.map(async (record, index) => {
      const fields = record.split("\0");
      const pathField = fields.find((field) => field.startsWith("worktree "));
      if (!pathField) throw new ApiServiceError("INVALID_REQUEST", "Git 工作树列表格式无法识别。");
      const listedPath = resolve(pathField.slice(9));
      const path = await realpath(listedPath).catch(() => listedPath);
      let available = false;
      try {
        available =
          (await stat(path)).isDirectory() && (await worktreeRepository(path)) === repository;
      } catch {
        /* Keep missing or disconnected entries for recovery. */
      }
      return {
        path,
        branch: fields.find((field) => field.startsWith("branch refs/heads/"))?.slice(18) ?? null,
        head: fields.find((field) => field.startsWith("HEAD "))?.slice(5) ?? "",
        isMain: index === 0,
        detached: fields.includes("detached"),
        locked: fields.some((field) => field === "locked" || field.startsWith("locked ")),
        prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")),
        available,
      };
    }),
  );
}

/** Verifies exact registration and repository identity; arbitrary absolute paths never grant access. */
export async function resolveGitWorktree(root: string, selected: string): Promise<string> {
  let canonical: string;
  try {
    canonical = await realpath(selected);
  } catch {
    throw new ApiServiceError("INVALID_REQUEST", "所选工作树目录不可用，请重新选择工作位置。");
  }
  const entry = (await readGitWorktrees(root)).find((item) => item.path === canonical);
  if (!entry?.available || entry.prunable)
    throw new ApiServiceError(
      "INVALID_REQUEST",
      "所选目录不是该仓库的可用工作树，请重新选择工作位置。",
    );
  return canonical;
}

/** Serializes application-owned worktree creation/removal across projects sharing a repository. */
export async function withWorktreeRepository<T>(
  repository: string,
  action: () => Promise<T>,
): Promise<T> {
  const previous = tails.get(repository) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((done) => {
    release = done;
  });
  const tail = previous.catch(() => undefined).then(() => current);
  tails.set(repository, tail);
  await previous.catch(() => undefined);
  try {
    return await action();
  } finally {
    release();
    if (tails.get(repository) === tail) tails.delete(repository);
  }
}

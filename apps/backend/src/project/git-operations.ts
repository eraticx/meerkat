import { execFile } from "node:child_process";
import { copyFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import type {
  CommitProjectChangesRequest,
  CommitProjectChangesResponse,
  PushProjectChangesRequest,
  PushProjectChangesResponse,
} from "@meerkat/protocol";

import { readProjectChanges } from "./git-review.js";

const execFileAsync = promisify(execFile);
const MAX_GIT_OUTPUT_BYTES = 8 * 1_024 * 1_024;
const LOCAL_OPERATION_TIMEOUT_MS = 120_000;
const PUSH_TIMEOUT_MS = 300_000;
const operationTails = new Map<string, Promise<void>>();

export type ProjectGitFailureReason =
  | "not-repository"
  | "root-mismatch"
  | "conflicts"
  | "nothing-to-commit"
  | "detached-head"
  | "remote-not-found"
  | "upstream-not-configured"
  | "commit-failed"
  | "index-sync-failed"
  | "push-failed";

/** Stable Git write failure mapped to a safe workspace API message. */
export class ProjectGitOperationError extends Error {
  public constructor(public readonly reason: ProjectGitFailureReason) {
    super(reason);
    this.name = "ProjectGitOperationError";
  }
}

/**
 * Creates one commit without exposing arbitrary Git arguments.
 *
 * Including unstaged files uses a temporary index, so a failed commit does not alter the user's
 * existing staging selection. A successful commit resets the real index to the new HEAD while
 * leaving the working tree untouched.
 *
 * @param rootPath - Canonical registered project root, which must equal the Git repository root.
 * @param input - Commit message and whether all working-tree changes should be included.
 * @returns Created commit identity and refreshed repository status.
 */
export function commitProjectChanges(
  rootPath: string,
  input: CommitProjectChangesRequest,
): Promise<CommitProjectChangesResponse> {
  return withGitOperationLock(rootPath, async () => {
    await assertRepositoryRoot(rootPath);
    const before = await readProjectChanges(rootPath);
    if (before.files.some((file) => file.kind === "conflicted")) {
      throw new ProjectGitOperationError("conflicts");
    }
    const commitFiles = input.includeUnstaged
      ? before.files
      : before.files.filter((file) => file.staged);
    if (commitFiles.length === 0) {
      throw new ProjectGitOperationError("nothing-to-commit");
    }

    const message = input.message.trim();
    if (!message) {
      throw new ProjectGitOperationError("commit-failed");
    }
    await commitWithTemporaryIndex(rootPath, message, input.includeUnstaged);

    const hash = (await runGit(rootPath, ["rev-parse", "HEAD"])).trim();
    const shortHash = (await runGit(rootPath, ["rev-parse", "--short=12", "HEAD"])).trim();
    return {
      commit: { hash, shortHash, branch: before.branch, message },
      changes: await readProjectChanges(rootPath),
    };
  });
}

/**
 * Pushes the current branch through its upstream or an explicitly selected existing remote.
 *
 * @param rootPath - Canonical registered project root, which must equal the Git repository root.
 * @param input - Null to use the configured upstream, or a remote name to create/update upstream.
 * @returns Push destination and refreshed repository status.
 */
export function pushProjectChanges(
  rootPath: string,
  input: PushProjectChangesRequest,
): Promise<PushProjectChangesResponse> {
  return withGitOperationLock(rootPath, async () => {
    await assertRepositoryRoot(rootPath);
    const before = await readProjectChanges(rootPath);
    if (!before.hasHead || !before.branch) {
      throw new ProjectGitOperationError("detached-head");
    }

    let remote: string;
    if (input.remote) {
      if (!before.remotes.includes(input.remote)) {
        throw new ProjectGitOperationError("remote-not-found");
      }
      remote = input.remote;
      await runPush(rootPath, [
        "push",
        "--porcelain",
        "--set-upstream",
        "--",
        remote,
        before.branch,
      ]);
    } else {
      if (!before.upstream || !before.upstreamRemote) {
        throw new ProjectGitOperationError("upstream-not-configured");
      }
      remote = before.upstreamRemote;
      const remoteBranch = before.upstream.slice(remote.length + 1);
      await runPush(rootPath, ["push", "--porcelain", "--", remote, `HEAD:${remoteBranch}`]);
    }

    const changes = await readProjectChanges(rootPath);
    return {
      push: {
        branch: before.branch,
        remote,
        upstream: changes.upstream ?? `${remote}/${before.branch}`,
      },
      changes,
    };
  });
}

async function commitWithTemporaryIndex(
  rootPath: string,
  message: string,
  includeUnstaged: boolean,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "meerkat-git-index-"));
  const temporaryIndex = join(directory, "index");
  try {
    const indexOutput = (await runGit(rootPath, ["rev-parse", "--git-path", "index"])).trim();
    const realIndex = resolve(rootPath, indexOutput);
    try {
      await copyFile(realIndex, temporaryIndex);
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }

    const environment = gitEnvironment({ GIT_INDEX_FILE: temporaryIndex });
    if (includeUnstaged) {
      await runGit(rootPath, ["add", "-A", "--", "."], environment);
    }
    await runCommit(rootPath, message, environment);
    try {
      await runGit(rootPath, ["reset", "--mixed", "--quiet", "HEAD"]);
    } catch {
      throw new ProjectGitOperationError("index-sync-failed");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function runCommit(
  rootPath: string,
  message: string,
  environment = gitEnvironment(),
): Promise<void> {
  try {
    await runGit(rootPath, ["commit", "-m", message], environment);
  } catch (error) {
    if (error instanceof ProjectGitOperationError) throw error;
    throw new ProjectGitOperationError("commit-failed");
  }
}

async function runPush(rootPath: string, arguments_: readonly string[]): Promise<void> {
  try {
    await runGit(rootPath, arguments_, gitEnvironment(), PUSH_TIMEOUT_MS);
  } catch {
    throw new ProjectGitOperationError("push-failed");
  }
}

async function assertRepositoryRoot(rootPath: string): Promise<void> {
  let repositoryRoot: string;
  try {
    repositoryRoot = (await runGit(rootPath, ["rev-parse", "--show-toplevel"])).replace(
      /\r?\n$/,
      "",
    );
  } catch {
    throw new ProjectGitOperationError("not-repository");
  }
  if ((await realpath(repositoryRoot)) !== (await realpath(rootPath))) {
    throw new ProjectGitOperationError("root-mismatch");
  }
}

function gitEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "Never",
    ...extra,
  };
}

async function runGit(
  rootPath: string,
  arguments_: readonly string[],
  environment = gitEnvironment(),
  timeout = LOCAL_OPERATION_TIMEOUT_MS,
): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", rootPath, ...arguments_], {
    encoding: "utf8",
    env: environment,
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    timeout,
  });
  return stdout;
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function withGitOperationLock<T>(rootPath: string, operation: () => Promise<T>): Promise<T> {
  const previous = operationTails.get(rootPath) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolveCurrent) => {
    release = resolveCurrent;
  });
  const tail = previous.catch(() => undefined).then(() => current);
  operationTails.set(rootPath, tail);
  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
    release();
    if (operationTails.get(rootPath) === tail) operationTails.delete(rootPath);
  }
}

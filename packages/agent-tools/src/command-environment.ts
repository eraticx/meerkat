import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, delimiter, win32 } from "node:path";

const LOGIN_SHELL_TIMEOUT_MS = 5_000;
const LOGIN_SHELL_OUTPUT_BYTES = 512 * 1024;
const POSIX_SHELL_NAMES = new Set(["bash", "dash", "ksh", "sh", "zsh"]);
const COMMAND_ENVIRONMENT_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SSH_AUTH_SOCK",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "GOPATH",
  "GOROOT",
  "JAVA_HOME",
  "NVM_DIR",
  "VOLTA_HOME",
  "PNPM_HOME",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
] as const;

interface CommandShell {
  path: string;
  label: string;
  arguments: (command: string) => string[];
}

const commandShell = resolveCommandShell();
let loginShellPathPromise: Promise<string | undefined> | undefined;

/** Human-readable name of the concrete non-interactive Shell used by the bash tool. */
export const COMMAND_SHELL_LABEL = commandShell.label;

/** @returns The executable and arguments used to invoke one non-interactive Shell command. */
export function commandShellInvocation(command: string): { file: string; arguments: string[] } {
  return { file: commandShell.path, arguments: commandShell.arguments(command) };
}

/**
 * Selects the non-sensitive parent variables needed by local development commands.
 *
 * @param source - Backend process environment, which may contain credentials.
 * @returns A fresh environment without provider or session secrets and with the login Shell PATH.
 */
export async function createCommandEnvironment(
  source: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  const environment = selectEnvironment(source);
  const loginShellPath = await resolveLoginShellPath(source);
  if (loginShellPath) {
    environment["PATH"] = mergePaths(loginShellPath, source["PATH"]);
  }
  if (process.platform !== "win32") {
    environment["SHELL"] = commandShell.path;
  }
  environment["NO_COLOR"] = "1";
  environment["FORCE_COLOR"] = "0";
  return environment;
}

function resolveCommandShell(): CommandShell {
  if (process.platform === "win32") {
    const file = process.env["COMSPEC"] || "cmd.exe";
    return {
      path: file,
      label: `Windows ${win32.basename(file)}`,
      arguments: (command) => ["/d", "/s", "/c", command],
    };
  }

  const preferred = process.env["SHELL"] || currentUserShell();
  const file = isAcceptablePosixShell(preferred)
    ? preferred
    : process.platform === "darwin" && existsSync("/bin/zsh")
      ? "/bin/zsh"
      : existsSync("/bin/bash")
        ? "/bin/bash"
        : "/bin/sh";
  const platform = process.platform === "darwin" ? "macOS" : "Linux";
  return {
    path: file,
    label: `${platform} ${basename(file)}`,
    arguments: (command) => ["-c", command],
  };
}

function isAcceptablePosixShell(file: string | undefined): file is string {
  return Boolean(file && existsSync(file) && POSIX_SHELL_NAMES.has(basename(file)));
}

export function resolveLoginShellPath(source: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (process.platform === "win32") return Promise.resolve(undefined);
  loginShellPathPromise ??= readLoginShellPath(source);
  return loginShellPathPromise;
}

/**
 * Resolves the user login shell PATH and platform-specific fallback search paths.
 * Populates targetEnv["PATH"] with merged deduplicated directories so desktop GUI
 * environments can execute user-installed CLI tools (e.g. npx, node, uvx, python).
 *
 * @param targetEnv - Environment object to enrich; defaults to process.env.
 * @returns The resolved and applied PATH string.
 */
export async function ensureProcessPath(
  targetEnv: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  if (process.platform === "win32") {
    const existing = targetEnv["PATH"] ?? targetEnv["Path"] ?? "";
    targetEnv["PATH"] = existing;
    if (!targetEnv["PATHEXT"]) {
      targetEnv["PATHEXT"] = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH";
    }
    return existing;
  }

  const loginShellPath = await resolveLoginShellPath(targetEnv);
  const commonFallbacks =
    process.platform === "darwin"
      ? [
          "/opt/homebrew/bin",
          "/opt/homebrew/sbin",
          "/usr/local/bin",
          "/usr/bin",
          "/bin",
          "/usr/sbin",
          "/sbin",
        ]
      : [
          "/usr/local/bin",
          "/usr/bin",
          "/bin",
          "/usr/sbin",
          "/sbin",
          "/snap/bin",
          ...(targetEnv["HOME"] ? [`${targetEnv["HOME"]}/.local/bin`] : []),
        ];

  const fallbackJoined = commonFallbacks.join(delimiter);
  const primary = loginShellPath ? mergePaths(loginShellPath, fallbackJoined) : fallbackJoined;
  const merged = mergePaths(primary, targetEnv["PATH"]);
  targetEnv["PATH"] = merged;
  return merged;
}

function readLoginShellPath(source: NodeJS.ProcessEnv): Promise<string | undefined> {
  const shell = source["SHELL"] || currentUserShell();
  if (!shell) return Promise.resolve(undefined);

  return new Promise((resolve) => {
    execFile(
      shell,
      ["-ilc", "/usr/bin/printf '\\n'; /usr/bin/env"],
      {
        encoding: "utf8",
        env: selectEnvironment(source),
        maxBuffer: LOGIN_SHELL_OUTPUT_BYTES,
        timeout: LOGIN_SHELL_TIMEOUT_MS,
        windowsHide: true,
      },
      (_error, stdout) => {
        const pathEntry = stdout.split(/\r?\n/).find((entry) => entry.startsWith("PATH="));
        resolve(pathEntry?.slice("PATH=".length) || undefined);
      },
    );
  });
}

function selectEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    COMMAND_ENVIRONMENT_KEYS.flatMap((key) =>
      source[key] === undefined ? [] : [[key, source[key]]],
    ),
  );
}

function currentUserShell(): string | undefined {
  try {
    return userInfo().shell || undefined;
  } catch {
    return undefined;
  }
}

function mergePaths(primary: string, fallback: string | undefined): string {
  return [...new Set([...primary.split(delimiter), ...(fallback?.split(delimiter) ?? [])])]
    .filter(Boolean)
    .join(delimiter);
}

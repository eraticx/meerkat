import { execFile } from "node:child_process";
import { constants, type Stats } from "node:fs";
import { chmod, lstat, mkdir, open, rename, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { getSystemErrorMap, promisify } from "node:util";

const systemCodes = new Set(Array.from(getSystemErrorMap().values(), ([code]) => code));
const execFileAsync = promisify(execFile);

/** The active file, with its size and final line boundary inspected through the same handle. */
export interface RuntimeLogFile {
  readonly handle: FileHandle;
  size: number;
  needsSeparator: boolean;
}

/** Returns an OS code without exposing paths, syscall arguments or error messages. */
export function filesystemErrorCode(error: unknown): string {
  const code =
    error instanceof Error ? Object.getOwnPropertyDescriptor(error, "code")?.value : undefined;
  return typeof code === "string" && systemCodes.has(code) ? code : "UNKNOWN";
}

/** Prepares the private sink and its two known archives; rejects unsafe paths or permissions. */
export async function openRuntimeLogFile(
  path: string,
  signal: AbortSignal,
): Promise<RuntimeLogFile> {
  signal.throwIfAborted();
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  signal.throwIfAborted();
  const directoryInfo = await lstat(directory);
  if (!directoryInfo.isDirectory()) throw unsafeLogPath();
  assertOwner(directoryInfo);
  if (process.platform !== "win32" && (directoryInfo.mode & 0o7777) !== 0o700) {
    signal.throwIfAborted();
    await chmod(directory, 0o700);
  }

  const existing = [directory, path];
  for (const candidate of [path, path + ".1", path + ".2"]) {
    signal.throwIfAborted();
    const info = await lstat(candidate).catch((error: unknown) => {
      if (filesystemErrorCode(error) !== "ENOENT") throw error;
      return undefined;
    });
    if (!info) continue;
    assertLogFile(info);
    if (candidate === path) continue;
    if (process.platform !== "win32" && (info.mode & 0o7777) !== 0o600) {
      signal.throwIfAborted();
      await chmod(candidate, 0o600);
    }
    existing.push(candidate);
  }

  signal.throwIfAborted();
  const handle = await open(
    path,
    constants.O_CREAT | constants.O_APPEND | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    signal.throwIfAborted();
    const info = await handle.stat();
    assertLogFile(info);
    signal.throwIfAborted();
    if (process.platform === "win32") await verifyWindowsLogAcl(existing, signal);
    else if ((info.mode & 0o7777) !== 0o600) await handle.chmod(0o600);
    signal.throwIfAborted();
    if (info.size === 0) return { handle, size: 0, needsSeparator: false };
    const tail = Buffer.alloc(1);
    const { bytesRead } = await handle.read(tail, 0, 1, info.size - 1);
    return { handle, size: info.size, needsSeparator: bytesRead !== 1 || tail[0] !== 0x0a };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

/** Rotates the fixed backup names after the caller has closed the active handle. */
export async function rotateRuntimeLogFiles(path: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  // Replacement retains .2 if a previous rotation moved .1 but could not move the active file.
  try {
    await rename(path + ".1", path + ".2");
  } catch (error) {
    if (filesystemErrorCode(error) !== "ENOENT") throw error;
  }
  signal.throwIfAborted();
  await rename(path, path + ".1");
}

function assertLogFile(info: Stats): void {
  if (!info.isFile() || info.nlink !== 1) throw unsafeLogPath();
  assertOwner(info);
}

function assertOwner(info: Stats): void {
  if (process.getuid && info.uid !== process.getuid()) throw unsafeLogPath();
}

function unsafeLogPath(): NodeJS.ErrnoException {
  return Object.assign(new Error("Runtime log path is not private"), { code: "EACCES" });
}

/** Checks the Windows profile ACL using SIDs, without changing user ACLs or logging command output. */
async function verifyWindowsLogAcl(paths: readonly string[], signal: AbortSignal): Promise<void> {
  const root = process.env["SystemRoot"] ?? process.env["SYSTEMROOT"];
  if (!root || !isAbsolute(root)) throw unsafeLogPath();
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$trusted = @([System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')",
    "foreach ($path in (ConvertFrom-Json -InputObject $env:MEERKAT_LOG_ACL_PATHS)) {",
    "  $acl = Get-Acl -LiteralPath $path",
    "  $raw = [System.Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)",
    "  if ($null -eq $raw.DiscretionaryAcl -or $trusted -notcontains $raw.Owner.Value) { exit 1 }",
    "  foreach ($ace in $raw.DiscretionaryAcl) {",
    "    if ($ace -isnot [System.Security.AccessControl.QualifiedAce]) { exit 1 }",
    "    if ($ace.AceQualifier -eq 'AccessAllowed' -and $trusted -notcontains $ace.SecurityIdentifier.Value) { exit 1 }",
    "  }",
    "}",
  ].join("\n");
  await execFileAsync(
    join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    {
      env: { SystemRoot: root, MEERKAT_LOG_ACL_PATHS: JSON.stringify(paths) },
      signal,
      timeout: 2_000,
      maxBuffer: 8 * 1024,
      windowsHide: true,
    },
  ).catch(() => {
    throw unsafeLogPath();
  });
}

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

const RIPGREP_ENVIRONMENT_KEY = "MEERKAT_RG_PATH";
const VALIDATION_TIMEOUT_MS = 5_000;

/** Returns the absolute application-managed ripgrep path configured for this Backend process. */
export function getRipgrepPath(): string {
  const configured = process.env[RIPGREP_ENVIRONMENT_KEY]?.trim();
  if (!configured) throw new Error("Meerkat 内置 ripgrep 路径未配置。");
  if (!isAbsolute(configured)) throw new Error("Meerkat 内置 ripgrep 路径必须是绝对路径。");
  return configured;
}

/**
 * Verifies ripgrep before the Backend accepts Session work.
 *
 * @param executable - Absolute executable path, defaulting to `MEERKAT_RG_PATH`.
 * @returns A promise resolved after the binary responds to `--version`.
 * @throws When the application resource is missing, not executable, or cannot start.
 */
export async function validateRipgrep(executable = getRipgrepPath()): Promise<void> {
  if (!isAbsolute(executable)) throw new Error("Meerkat 内置 ripgrep 路径必须是绝对路径。");
  const metadata = await stat(executable).catch(() => null);
  if (!metadata?.isFile()) throw new Error("Meerkat 安装不完整：未找到内置 ripgrep。");
  await access(executable, constants.X_OK).catch(() => {
    throw new Error("Meerkat 安装不完整：内置 ripgrep 不可执行。");
  });
  await new Promise<void>((resolve, reject) => {
    execFile(
      executable,
      ["--version"],
      { timeout: VALIDATION_TIMEOUT_MS, windowsHide: true },
      (error) => {
        if (error) {
          reject(new Error("Meerkat 安装不完整：内置 ripgrep 无法启动。", { cause: error }));
          return;
        }
        resolve();
      },
    );
  });
}

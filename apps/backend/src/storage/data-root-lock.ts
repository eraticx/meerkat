import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";

import BetterSqlite3 from "better-sqlite3";

/**
 * Holds an OS-backed exclusive lock for this data root until the Backend database closes.
 * SQLite releases the lock after a crash; the dedicated lock file must never be unlinked.
 * @throws When another process owns the root or the lock cannot be opened.
 */
export async function acquireDataRootLock(rootDirectory: string): Promise<() => void> {
  await mkdir(rootDirectory, { recursive: true, mode: 0o700 });
  const lockFile = join(rootDirectory, ".backend-lock.sqlite3");
  const binding = process.env["MEERKAT_SQLITE_BINDING"]?.trim();
  const client = new BetterSqlite3(lockFile, {
    timeout: 0,
    ...(binding ? { nativeBinding: binding } : {}),
  });
  try {
    if (process.platform !== "win32") await chmod(lockFile, 0o600);
    client.pragma("locking_mode = EXCLUSIVE");
    client.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    client.close();
    // Native error messages may contain private paths; retain only the stable failure code.
    const cause =
      error && typeof error === "object" && "code" in error ? error.code : "LOCK_FAILED";
    throw new Error(
      cause === "SQLITE_BUSY"
        ? "数据目录已由另一个 Backend 进程使用。"
        : "无法取得数据目录排他锁。",
      {
        // eslint-disable-next-line preserve-caught-error -- Retain the code without native private paths.
        cause,
      },
    );
  }
  return () => {
    if (client.open) client.close();
  };
}

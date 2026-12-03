import { open } from "node:fs/promises";

/** 持久化原子重命名及目录创建的目录项；Windows 不支持目录句柄 fsync，由文件刷盘保证写入。 */
export async function syncProjectDirectory(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

import { mkdir } from "node:fs/promises";

import { MeerkatConfigStore } from "./config-store.js";
import { initializeMeerkatConfig } from "./config.js";
import { acquireDataRootLock } from "./data-root-lock.js";
import { openMeerkatDatabase, type MeerkatDatabase } from "./database.js";
import { resolveMeerkatPaths, type MeerkatPaths } from "./paths.js";

/** Fully initialized storage resources owned by the Backend process. */
export interface MeerkatStorage {
  paths: MeerkatPaths;
  configStore: MeerkatConfigStore;
  database: MeerkatDatabase;
}

/**
 * 初始化当前版本的数据目录、配置和业务库，数据根锁持有至 database.close()。
 * @param rootDirectory 当前运行环境的数据根目录。
 * @returns 已初始化的路径、配置及数据库连接。
 * @throws 数据根被占用或初始化失败时抛错，并释放已取得的连接和锁。
 */
export async function initializeMeerkatStorage(rootDirectory: string): Promise<MeerkatStorage> {
  const paths = resolveMeerkatPaths(rootDirectory);
  const release = await acquireDataRootLock(rootDirectory);
  let database: MeerkatDatabase | null = null;
  try {
    await Promise.all(
      [
        paths.defaultWorkspaceDirectory,
        paths.projectWorkspaceDirectory,
        paths.worktreesDirectory,
        paths.pendingAttachmentsDirectory,
        paths.commandOutputDirectory,
        paths.skillsDirectory,
        paths.piAgentDirectory,
        paths.sessionsDirectory,
        paths.databaseDirectory,
      ].map((directory) => mkdir(directory, { recursive: true, mode: 0o700 })),
    );

    const config = await initializeMeerkatConfig(paths.configFile);
    const configStore = new MeerkatConfigStore(paths.configFile, config);
    database = await openMeerkatDatabase(paths.databaseFile);
    const closeDatabase = database.close;
    database.close = () => {
      try {
        closeDatabase();
      } finally {
        release();
      }
    };
    return { paths, configStore, database };
  } catch (error) {
    try {
      database?.close();
    } finally {
      release();
    }
    throw error;
  }
}

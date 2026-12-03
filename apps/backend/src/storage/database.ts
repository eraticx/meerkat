import { chmod } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import BetterSqlite3 from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

const DEFAULT_MIGRATIONS_DIRECTORY = fileURLToPath(new URL("../../drizzle", import.meta.url));
const PACKAGED_MIGRATIONS_DIRECTORY = process.env["MEERKAT_MIGRATIONS_DIRECTORY"]?.trim();
const PACKAGED_SQLITE_BINDING = process.env["MEERKAT_SQLITE_BINDING"]?.trim();

/** Open SQLite resources owned by the Backend process. */
export interface MeerkatDatabase {
  client: BetterSqlite3.Database;
  orm: BetterSQLite3Database;
  close: () => void;
}

/**
 * 打开业务库，设置运行参数并应用 Drizzle DDL；仅支持当前建库基线。
 *
 * @param databaseFile meerkat.sqlite3 的绝对路径，父目录必须已存在。
 * @param migrationsDirectory Drizzle DDL 目录，打包环境可通过环境变量覆盖。
 * @returns 原生连接、Drizzle 数据库及幂等关闭函数。
 * @throws SQLite 打开、配置或 DDL 应用失败时抛错并关闭连接。
 */
export async function openMeerkatDatabase(
  databaseFile: string,
  migrationsDirectory: string = PACKAGED_MIGRATIONS_DIRECTORY || DEFAULT_MIGRATIONS_DIRECTORY,
): Promise<MeerkatDatabase> {
  const client = new BetterSqlite3(
    databaseFile,
    PACKAGED_SQLITE_BINDING ? { nativeBinding: PACKAGED_SQLITE_BINDING } : undefined,
  );
  let closed = false;

  try {
    client.pragma("foreign_keys = ON");
    client.pragma("journal_mode = WAL");
    client.pragma("synchronous = FULL");
    client.pragma("busy_timeout = 5000");

    if (process.platform !== "win32") {
      await chmod(databaseFile, 0o600);
    }

    const orm = drizzle(client);
    migrate(orm, { migrationsFolder: migrationsDirectory });

    return {
      client,
      orm,
      close: () => {
        if (!closed) {
          client.close();
          closed = true;
        }
      },
    };
  } catch (error) {
    client.close();
    throw error;
  }
}

import { join } from "node:path";

/** Absolute paths for all Backend-owned Meerkat runtime data. */
export interface MeerkatPaths {
  rootDirectory: string;
  /** Optional environment-wide Agent instructions applied to every Session. */
  globalAgentsFile: string;
  /** Current plain-text runtime log; numbered siblings are bounded rotation backups. */
  runtimeLogFile: string;
  defaultWorkspaceDirectory: string;
  projectWorkspaceDirectory: string;
  /** Independent Git working trees; never removed by Session or project cleanup. */
  worktreesDirectory: string;
  /** Default parent of user-owned video project directories; created on first use, never cleaned. */
  videoProjectsDirectory: string;
  /** 尚未归属会话的上传；归档后文件位于 sessions/<id>/attachments。 */
  pendingAttachmentsDirectory: string;
  /** Directory containing retained full output for truncated command results. */
  commandOutputDirectory: string;
  skillsDirectory: string;
  /** Directory for Windows DPAPI-protected MCP records, created only on a secure write. */
  mcpCredentialsDirectory: string;
  /** Pi Coding Agent global directory scoped to the active Meerkat environment. */
  piAgentDirectory: string;
  /** 会话私有附件及 Markdown 计划文件。 */
  sessionsDirectory: string;
  databaseDirectory: string;
  databaseFile: string;
  /** 独立观测库；损坏、清理或停用不影响业务 SQLite。 */
  telemetryDatabaseFile: string;
  configFile: string;
}

/**
 * Resolves the fixed Meerkat data layout below a runtime-specific root directory.
 *
 * @param rootDirectory - Absolute data root selected by the Backend runtime environment.
 * @returns Absolute paths rooted at `rootDirectory`.
 */
export function resolveMeerkatPaths(rootDirectory: string): MeerkatPaths {
  return {
    rootDirectory,
    globalAgentsFile: join(rootDirectory, "AGENTS.md"),
    runtimeLogFile: join(rootDirectory, "logs", "meerkat.log"),
    defaultWorkspaceDirectory: join(rootDirectory, "default-workspace"),
    projectWorkspaceDirectory: join(rootDirectory, "project-workspace"),
    worktreesDirectory: join(rootDirectory, "worktrees"),
    videoProjectsDirectory: join(rootDirectory, "video-projects"),
    pendingAttachmentsDirectory: join(rootDirectory, "uploads", "attachments"),
    commandOutputDirectory: join(rootDirectory, "command-output"),
    skillsDirectory: join(rootDirectory, "skills"),
    mcpCredentialsDirectory: join(rootDirectory, "credentials", "mcp"),
    piAgentDirectory: join(rootDirectory, "pi"),
    sessionsDirectory: join(rootDirectory, "sessions"),
    databaseDirectory: join(rootDirectory, "db"),
    databaseFile: join(rootDirectory, "db", "meerkat.sqlite3"),
    telemetryDatabaseFile: join(rootDirectory, "db", "telemetry.sqlite3"),
    configFile: join(rootDirectory, "meerkat.json"),
  };
}

import { once } from "node:events";

import { closeSharedNetworkDispatcher, initializeNetworkProxy } from "@meerkat/network";

import { AttachmentService } from "./attachment/service.js";
import { AgentService } from "./agent/service.js";
import { resolveMeerkatEnvironmentDefaults } from "./environment.js";
import { ModelProviderService } from "./model/configure.js";
import { McpServerService } from "./mcp/configure.js";
import { PersonalizationService } from "./personalization/service.js";
import { CommandPermissionService } from "./permission/command-service.js";
import { ProjectService } from "./project/service.js";
import { SkillService } from "./skill/service.js";
import { SlashCommandService } from "./slash/service.js";
import {
  createMeerkatHttpServer,
  DEFAULT_BACKEND_HOST,
  resolveBackendPort,
} from "./server/http.js";
import { resolveBackendSessionToken } from "./server/session-auth.js";
import { initializeMeerkatStorage } from "./storage/initialize.js";
import { MeerkatConfigStore } from "./storage/config-store.js";
import { WorkspaceService } from "./workspace/service.js";
import {
  closeRuntimeLogging,
  initializeRuntimeLogging,
  logRuntimeFailure,
  logRuntimeInfo,
} from "./logging.js";
import { ensureProcessPath, validateRipgrep } from "@meerkat/agent-tools";
import { resolveMeerkatPaths } from "./storage/paths.js";
import { SessionCompactionSettingsService } from "./session/compaction-settings.js";
import { SessionModelRuntime } from "./session/host/model-runtime.js";
import { VideoCanvasService } from "./video-canvas/service.js";
import { ImageGenerationRepository } from "./image-generation/repository.js";
import { reconcileSessions } from "./session/reconciler.js";
import { SessionRegistry } from "./session/registry.js";
import { SessionRepository } from "./session/repository.js";
import { SessionService } from "./session/service.js";
import { TelemetryService } from "./telemetry/service.js";

const environment = resolveMeerkatEnvironmentDefaults(process.env["MEERKAT_ENV"]);
const runtimePaths = resolveMeerkatPaths(environment.dataDirectory);
// Pi's built-in MCP OAuth store resolves this process-wide directory independently of SDK cwd.
process.env["PI_CODING_AGENT_DIR"] = runtimePaths.piAgentDirectory;
const parentProcessId = parseProcessId(process.env["MEERKAT_PARENT_PID"]);
await initializeRuntimeLogging(runtimePaths.runtimeLogFile);
logRuntimeInfo("Backend starting", {
  environment: environment.environment,
  nodeVersion: process.version,
  platform: process.platform,
  architecture: process.arch,
  parentPid: parentProcessId ?? undefined,
});

try {
  await configureRipgrepPath(environment.environment);
} catch (error) {
  logRuntimeFailure("Ripgrep initialization failed", error);
  await closeRuntimeLogging();
  throw error;
}

try {
  await ensureProcessPath();
} catch (error) {
  logRuntimeFailure("Process PATH initialization failed", error);
}

// Proxy settings are read once; later system proxy changes take effect after an app restart.
logRuntimeInfo("Network proxy settings applied", { ...(await initializeNetworkProxy()) });

try {
  await startBackend();
} catch (error) {
  logRuntimeFailure("Backend startup failed", error);
  await closeSharedNetworkDispatcher();
  await closeRuntimeLogging();
  throw error;
}

/** Initializes Backend services and keeps their coordinated shutdown handlers alive. */
async function startBackend(): Promise<void> {
  const sessionToken = resolveBackendSessionToken(
    environment.environment,
    process.env["MEERKAT_SESSION_TOKEN"],
  );
  const storage = await initializeMeerkatStorage(environment.dataDirectory);
  const sessionRepository = new SessionRepository(storage.database);
  const imageRepository = new ImageGenerationRepository(storage.database);
  const configStore = new MeerkatConfigStore(storage.paths.configFile, storage.config);
  const agentService = new AgentService(configStore, storage.database);
  const modelProviderService = new ModelProviderService(configStore);
  const mcpServerService = new McpServerService(configStore);
  const commandPermissionService = new CommandPermissionService(configStore);
  const compactionSettingsService = new SessionCompactionSettingsService(configStore);
  const personalizationService = new PersonalizationService(storage.paths.globalAgentsFile);
  const skillService = new SkillService([
    storage.paths.skillsDirectory,
    environment.sharedSkillsDirectory,
  ]);
  const attachmentService = new AttachmentService(storage.database, storage.paths);
  agentService.ensureDefaultAgent();
  let indexResult;
  try {
    indexResult = await reconcileSessions(
      sessionRepository,
      imageRepository,
      attachmentService,
      storage.paths.defaultWorkspaceDirectory,
    );
  } catch (error) {
    storage.database.close();
    throw error;
  }
  if (
    indexResult.added > 0 ||
    indexResult.refreshed > 0 ||
    indexResult.removed > 0 ||
    indexResult.unreadable > 0
  ) {
    logRuntimeInfo("Session storage reconciled", { ...indexResult });
  }
  try {
    const deletedCount = await attachmentService.cleanupAbandonedPendingAttachments();
    if (deletedCount > 0) {
      logRuntimeInfo("Abandoned pending attachments cleaned", { deletedCount });
    }
  } catch (error) {
    logRuntimeFailure("Abandoned pending attachment cleanup failed", error);
  }
  const projectService = new ProjectService(
    storage.database,
    storage.paths.projectWorkspaceDirectory,
    storage.paths.worktreesDirectory,
    storage.paths.videoProjectsDirectory,
  );
  await projectService.initializeWorkspaces();
  const workspaceService = new WorkspaceService(
    projectService,
    storage.paths.defaultWorkspaceDirectory,
    storage.paths.commandOutputDirectory,
  );
  await workspaceService.initializeCommandOutputs();
  const slashCommandService = new SlashCommandService(mcpServerService, skillService);
  const sessionModels = await SessionModelRuntime.create(modelProviderService);
  const videoCanvas = new VideoCanvasService(
    storage.database,
    projectService,
    modelProviderService,
    sessionModels.runtime,
  );
  await videoCanvas.executions.recover();
  const telemetry = new TelemetryService({
    file: storage.paths.telemetryDatabaseFile,
    enabled: storage.config.telemetry?.enabled ?? true,
    historyDays: storage.config.telemetry?.maxHistoryDays ?? 7,
    diagnostic: (reasonCode) => logRuntimeInfo("Telemetry degraded", { reasonCode }),
  });
  const sessionRegistry = new SessionRegistry({
    configStore,
    repository: sessionRepository,
    imageRepository,
    traces: telemetry,
    models: sessionModels,
    agents: agentService,
    attachments: attachmentService,
    workspaces: workspaceService,
    commandPermissions: commandPermissionService,
    slashCommands: slashCommandService,
    paths: storage.paths,
    sharedSkillsDirectory: environment.sharedSkillsDirectory,
  });
  mcpServerService.setSessionInvalidator(() => sessionRegistry.invalidateMcpServer());
  const sessionService = new SessionService(
    sessionRepository,
    sessionRegistry,
    sessionModels,
    agentService,
    workspaceService,
    attachmentService,
    telemetry,
    storage.paths,
  );
  const server = createMeerkatHttpServer(
    sessionService,
    agentService,
    personalizationService,
    compactionSettingsService,
    modelProviderService,
    mcpServerService,
    commandPermissionService,
    slashCommandService,
    projectService,
    attachmentService,
    sessionToken,
    videoCanvas,
  );
  const port = resolveBackendPort(process.env["MEERKAT_BACKEND_PORT"], environment.backendPort);

  try {
    await telemetry.start();
    server.listen(port, DEFAULT_BACKEND_HOST);
    await once(server, "listening");
  } catch (error) {
    await videoCanvas.executions.close();
    await sessionService.close();
    await telemetry.close();
    await mcpServerService.closeConnections();
    storage.database.close();
    throw error;
  }

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    await videoCanvas.executions.close();
    await sessionService.close();
    await telemetry.close();
    storage.database.close();
    throw new Error("Backend did not bind to a TCP address.");
  }
  console.info(`[meerkat] Backend listening on http://${DEFAULT_BACKEND_HOST}:${address.port}`);
  console.info(`MEERKAT_BACKEND_READY ${JSON.stringify({ port: address.port })}`);
  logRuntimeInfo("Backend ready", { port: address.port });

  let shuttingDown = false;
  let controlBuffer = "";
  const parentWatchdog =
    environment.environment === "production" && parentProcessId !== null
      ? setInterval(() => {
          try {
            process.kill(parentProcessId, 0);
          } catch (error) {
            if (isMissingProcessError(error)) {
              void shutdown().catch(handleShutdownFailure);
            }
          }
        }, 1_000)
      : null;
  parentWatchdog?.unref();

  /** Stops active Session work, closes durable resources and flushes the runtime log. */
  async function shutdown(): Promise<void> {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    if (parentWatchdog) clearInterval(parentWatchdog);
    logRuntimeInfo("Backend shutdown started");
    process.stdin.off("data", handleControlInput);
    process.stdin.off("end", handleControlEnd);
    process.stdin.pause();
    const closed = once(server, "close");
    server.close();
    try {
      await videoCanvas.executions.close();
      await sessionService.close();
      await mcpServerService.closeConnections();
      await closed;
      await closeSharedNetworkDispatcher();
    } finally {
      try {
        await telemetry.close();
      } finally {
        storage.database.close();
      }
    }
    logRuntimeInfo("Backend stopped");
    await closeRuntimeLogging();
    // Custom signal handling disables Node's default exit; watch mode otherwise stays alive.
    process.exit(0);
  }

  async function handleShutdownFailure(error: unknown): Promise<never> {
    logRuntimeFailure("Backend shutdown failed", error);
    try {
      await closeRuntimeLogging();
    } finally {
      process.exit(1);
    }
  }

  function handleControlInput(chunk: string): void {
    controlBuffer += chunk;
    const lines = controlBuffer.split(/\r?\n/);
    controlBuffer = lines.pop() ?? "";
    if (lines.some((line) => line.trim() === "shutdown")) {
      void shutdown().catch(handleShutdownFailure);
    }
  }

  function handleControlEnd(): void {
    // The packaged Backend must not outlive a crashed or force-closed desktop parent.
    if (environment.environment === "production" || controlBuffer.trim() === "shutdown") {
      void shutdown().catch(handleShutdownFailure);
    }
  }

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", handleControlInput);
  process.stdin.once("end", handleControlEnd);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void shutdown().catch(handleShutdownFailure);
    });
  }
}

/** Configures development from the locked platform package and validates every runtime binary. */
async function configureRipgrepPath(mode: "development" | "production"): Promise<void> {
  if (!process.env["MEERKAT_RG_PATH"]?.trim() && mode === "development") {
    try {
      const module = await import("@vscode/ripgrep");
      process.env["MEERKAT_RG_PATH"] = module.rgPath;
    } catch (error) {
      throw new Error("开发环境缺少受控的 ripgrep 依赖，请重新安装 Backend 依赖。", {
        cause: error,
      });
    }
  }
  await validateRipgrep();
}

function parseProcessId(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const processId = Number(value);
  return Number.isSafeInteger(processId) && processId > 0 ? processId : null;
}

function isMissingProcessError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ESRCH"
  );
}

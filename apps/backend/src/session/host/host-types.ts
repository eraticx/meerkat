import type { AttachmentService } from "../../attachment/service.js";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { SessionManager } from "@earendil-works/pi-coding-agent";

import type { PiThinkingLevel } from "@meerkat/protocol";

import type { AgentService } from "../../agent/service.js";
import type { CommandPermissionService } from "../../permission/command-service.js";
import type { SlashCommandService } from "../../slash/service.js";
import type { MeerkatPaths } from "../../storage/paths.js";
import type { WorkspaceService } from "../../workspace/service.js";
import type { SessionRecord, SessionRepository } from "../repository.js";
import type { SessionModelRuntime } from "./model-runtime.js";
import type { TelemetryService } from "../../telemetry/service.js";
import type { ImageGenerationRepository } from "../../image-generation/repository.js";
import type { RuntimeStreamBudget } from "../runtime/runtime-stream-buffer.js";
import type { MeerkatConfigStore } from "../../storage/config-store.js";

/** Dependencies and initial Pi state required to create one Session Host. */
export interface SessionHostOptions {
  configStore: MeerkatConfigStore;
  runtimeBudget: RuntimeStreamBudget;
  manager: SessionManager;
  metadata: SessionRecord;
  repository: SessionRepository;
  imageRepository: ImageGenerationRepository;
  traces: TelemetryService;
  models: SessionModelRuntime;
  agents: AgentService;
  attachments: AttachmentService;
  workspaces: WorkspaceService;
  commandPermissions: CommandPermissionService;
  slashCommands: SlashCommandService;
  paths: Pick<
    MeerkatPaths,
    "piAgentDirectory" | "globalAgentsFile" | "skillsDirectory" | "sessionsDirectory"
  >;
  sharedSkillsDirectory: string;
  initialModel?: Model<Api>;
  initialThinkingLevel?: PiThinkingLevel;
}

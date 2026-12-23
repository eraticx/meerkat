import { ApiServiceError } from "../../server/errors.js";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { Agent } from "@earendil-works/pi-agent-core";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  type CreateAgentSessionRuntimeFactory,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { createToolExecutionService, type AgentPermissionContext } from "@meerkat/tool-execution";
import { piThinkingLevelSchema, type PiThinkingLevel } from "@meerkat/protocol";
import { agentAllowsToolCapability, toolsForAgent } from "../../agent/tool-policy.js";
import { createAuthorizationExtension } from "../tools/authorization.js";
import { SessionToolCalls } from "../tools/tool-call-identity.js";
import { createSessionCodemodeExtension } from "../tools/codemode.js";
import { createResponseFileMutationObserver } from "../../project/response-file-changes.js";
import { createSessionSkillResourceOptions } from "./resource-paths.js";
import { buildSessionSystemPrompt } from "./system-prompt.js";
import { installToolResultFinalizer } from "../tools/tool-finalizer.js";
import { createToolLifecycleExtension } from "../tools/tool-lifecycle-extension.js";
import type { SessionToolLifecycle } from "../tools/tool-lifecycle.js";
import { resolvePersistedSessionModel, resolveRuntimeModel } from "./model-selection.js";
import { createPlanningExtension } from "../planning/planning.js";
import { createPlanTools } from "../planning/plan-tools.js";
import { createQuestionTool } from "../tools/question-tools.js";
import { ImageToolRuntime } from "../../image-generation/tool-runtime.js";
import {
  createImageRequestExtension,
  type SessionImageRequests,
} from "../../image-generation/session.js";
import type { SessionHostOptions } from "./host-types.js";
import type { SessionRecord } from "../repository.js";
import type { SessionAttachmentStorage } from "./attachment-storage.js";
import type { SessionUiBridge } from "./ui-bridge.js";
import type { SessionTaskRuntime } from "../tasks/task-runtime.js";
import { createTaskContextExtension } from "../tasks/task-context.js";
import { createUserImageMessageExtension } from "./user-image-messages.js";
import { createPromptModelSectionExtension } from "./prompt-model-section.js";

/** Host 持有资源及重绑定状态；此工厂仅装配当前 Pi 模型、权限、工具和扩展。 */
interface HostRuntimeConfig {
  assertAuthorizationContext: () => void;
  tools: SessionToolLifecycle;
  tasks: SessionTaskRuntime;
  bindInputs: (agent: Agent) => void;
  queuedInputText: (message: object) => string | undefined;
  host: SessionHostOptions;
  metadata: SessionRecord;
  model: Model<Api> | undefined;
  thinkingLevel: PiThinkingLevel | undefined;
  approvedToolCalls: Set<string>;
  attachments: SessionAttachmentStorage;
  imageRequests: SessionImageRequests;
  ui: SessionUiBridge;
  onPermissionContext: (context: AgentPermissionContext) => void;
  onExtensionError: (error: { extensionPath: string; event: string; error: string }) => void;
}

/** 装配普通对话运行时；图片请求作为普通会话中的受控工具执行。 */
export async function createHostRuntime(
  input: Parameters<CreateAgentSessionRuntimeFactory>[0],
  config: HostRuntimeConfig,
): ReturnType<CreateAgentSessionRuntimeFactory> {
  const manager = input.sessionManager;
  const calls = new SessionToolCalls(manager);
  const agent = config.host.agents.getAgent(config.metadata.agentId);
  const permissionContext: AgentPermissionContext = { mode: config.metadata.permissionMode };
  config.onPermissionContext(permissionContext);
  const workspace = await config.host.workspaces.prepare(
    manager.getSessionId(),
    config.metadata.projectId,
    config.metadata.workDirectory,
  );
  config.host.workspaces.requireWorkspace(workspace);
  if (workspace.rootPath !== input.cwd)
    throw new ApiServiceError("INVALID_REQUEST", "项目工作目录已变化，请重新打开会话。");
  const capability = await config.host.slashCommands.createCapabilityTools(
    workspace.projectId ? workspace.rootPath : null,
  );
  const images = new ImageToolRuntime({
    manager,
    tools: config.tools,
    storage: config.host.repository.runtime,
    models: config.host.models,
    attachments: config.host.attachments,
    requests: config.imageRequests,
  });
  const rawTools = {
    ...toolsForAgent(agent.toolPolicy, {
      ...config.host.workspaces.createTools(
        workspace,
        (commands) => config.host.commandPermissions.allows(commands),
        config.model?.name,
        workspace.projectId
          ? createResponseFileMutationObserver(manager, calls, workspace.additionalRootPaths)
          : undefined,
      ),
      ...capability.tools,
      ...createPlanTools(manager, config.host.paths.sessionsDirectory),
      ...config.tasks.createTools(),
    }),
    request_user_input: createQuestionTool(config.ui, config.tools),
    ...images.tools,
  };
  const permissionKey = () =>
    JSON.stringify({
      mode: permissionContext.mode,
      workspace: [workspace.rootPath, ...workspace.additionalRootPaths],
      commands: config.host.commandPermissions.listRules(),
    });
  const assertContext = () => {
    config.assertAuthorizationContext();
    config.host.workspaces.requireWorkspace(workspace);
  };
  const execution = createToolExecutionService(rawTools, {
    sessionId: input.sessionManager.getSessionId(),
    workspaceScope: workspace.rootPath,
    permissionContext,
    beforeExecute: (invocation, tool) => {
      assertContext();
      images.beforeExecute(invocation);
      config.tools.beforeExecute(invocation, tool, permissionKey());
    },
    execute: (invocation, action) =>
      calls.run(invocation.toolCallId, invocation.abortSignal, action),
    runtimeContext: (toolCallId, context) =>
      calls.guardContext(toolCallId, context, (outcome) =>
        config.tasks.normalizeChildOutcome(outcome),
      ),
    resolveToolCallIdentity: (toolCallId) => calls.resolve(toolCallId),
    wasApproved: (toolCallId) => config.approvedToolCalls.has(toolCallId),
    onToolRegistered: (toolName) => {
      config.ui.cancelApprovals(config.tools.invalidateApprovals("TOOL_CHANGED", toolName));
    },
  });
  const customTools: ToolDefinition[] = execution
    .createToolDefinitions()
    .map((tool) =>
      tool.name === "generate_image"
        ? { ...tool, exposure: "deferred" as const }
        : tool.name === "generate_images" || tool.name === "request_user_input"
          ? { ...tool, exposure: "model-only" as const }
          : tool,
    );
  const authorizationExtension = createAuthorizationExtension(
    execution,
    config.approvedToolCalls,
    calls,
    config.tools,
    permissionKey,
    config.ui,
    (toolCallId, toolName, value, action) => images.prepare(toolCallId, toolName, value, action),
    assertContext,
  );
  const prompts = await buildSessionSystemPrompt(
    agent,
    config.metadata.permissionMode,
    config.host.paths.globalAgentsFile,
    Object.hasOwn(rawTools, "read_skill") ? capability.skillDescriptors : [],
  );
  if (workspace.additionalRootPaths.length) {
    prompts.push(
      [
        "当前项目包含多个已授权目录：",
        `主要目录：${JSON.stringify(workspace.rootPath)}`,
        ...workspace.additionalRootPaths.map((root) => `附加目录：${JSON.stringify(root)}`),
        "相对路径和默认命令目录均以主要目录为准。访问附加目录请使用绝对路径，执行命令时通过 cwd 指定对应目录。搜索默认仅覆盖主要目录，按任务需要分别搜索附加目录。",
        "修改每个目录前先读取该目录适用的 AGENTS.md；附加目录的指令仅作用于该目录。项目级 Skill 和 Git 面板跟随主要目录。",
      ].join("\n"),
    );
  }
  const services = await createAgentSessionServices({
    cwd: input.cwd,
    agentDir: input.agentDir,
    modelRuntime: config.host.models.runtime,
    resourceLoaderOptions: {
      ...createSessionSkillResourceOptions(capability.skillDescriptors),
      extensionFactories: [
        createToolLifecycleExtension(
          execution,
          calls,
          config.tools,
          config.approvedToolCalls,
          config.attachments,
          (toolCallId, result) => images.finalize(toolCallId, result),
        ),
        images.extension,
        createSessionCodemodeExtension(execution),
        ...config.host.slashCommands.createMcpExtensions(
          execution,
          permissionContext,
          input.agentDir,
          manager,
          agentAllowsToolCapability(agent.toolPolicy, "extension.execute"),
        ),
        authorizationExtension,
        createPlanningExtension(manager, Object.hasOwn(rawTools, "write_plan")),
        ...(Object.hasOwn(rawTools, "todowrite")
          ? [createTaskContextExtension(manager, config.host.repository.runtime)]
          : []),
        createImageRequestExtension(config.imageRequests, () => config.host.models.images.list()),
        createUserImageMessageExtension(config.queuedInputText),
        createPromptModelSectionExtension(config.host.models),
      ],
      appendSystemPrompt: prompts,
      noThemes: true,
    },
  });
  const model = await resolveRuntimeModel(config.model, manager, config.host.models);
  // Pi does not restore thinking for a Session with settings Entries but no messages.
  const thinkingLevel =
    config.thinkingLevel ??
    piThinkingLevelSchema.safeParse(
      manager.getBranch().findLast((entry) => entry.type === "thinking_level_change")
        ?.thinkingLevel,
    ).data;
  const created = await createAgentSessionFromServices({
    services,
    sessionManager: manager,
    ...(input.sessionStartEvent ? { sessionStartEvent: input.sessionStartEvent } : {}),
    ...(model ? { model } : {}),
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    // A public allowlist restricts built-ins while keeping MCP eligible for native tool search.
    tools: [
      ...customTools.filter((tool) => tool.name !== "generate_image").map((tool) => tool.name),
      "codemode",
      ...(agentAllowsToolCapability(agent.toolPolicy, "extension.execute") ? ["tool_search"] : []),
    ],
    customTools,
  });
  config.bindInputs(created.session.agent);
  // 保存当前实际模型选择，保证后续重建与列表投影一致。
  const actualModel = created.session.model;
  const storedModel = resolvePersistedSessionModel(manager);
  if (
    actualModel &&
    (storedModel?.provider !== actualModel.provider || storedModel.modelId !== actualModel.id)
  ) {
    manager.appendModelChange(actualModel.provider, actualModel.id);
  }
  // Pi clamps restored levels in memory; persist only that resolved state so the list cache agrees.
  if (manager.buildSessionContext().thinkingLevel !== created.session.thinkingLevel) {
    manager.appendThinkingLevelChange(created.session.thinkingLevel);
  }
  config.attachments.bindAgent(created.session.agent);
  installToolResultFinalizer(
    created.session.agent,
    execution,
    (toolCallId) => {
      config.approvedToolCalls.delete(toolCallId);
    },
    (toolCallId, result) =>
      config.attachments.captureToolResult(images.finalize(toolCallId, result)),
    (toolCallId, error) => {
      try {
        calls.fail(toolCallId);
      } finally {
        config.tools.fail(error);
      }
    },
  );
  await created.session.bindExtensions({
    uiContext: config.ui.createContext(),
    mode: "rpc",
    onError: config.onExtensionError,
  });
  return { ...created, services, diagnostics: services.diagnostics };
}

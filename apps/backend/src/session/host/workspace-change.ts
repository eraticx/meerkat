import type { AgentService } from "../../agent/service.js";
import type { WorkspaceService } from "../../workspace/service.js";
import type { Session, UpdateSessionRequest } from "@meerkat/protocol";
import type { SessionRegistry } from "../registry.js";
import type { SessionRepository } from "../repository.js";
import { SessionBusyError, SessionNotFoundError } from "../errors.js";

/** Changes execution scope without loading an unavailable old Host; holds both roots through rollback. */
export async function changeSessionWorkspace(
  sessionId: string,
  request: UpdateSessionRequest,
  registry: SessionRegistry,
  repository: SessionRepository,
  workspaces: WorkspaceService,
  agents: AgentService,
): Promise<Session> {
  return registry.changeWorkspace(sessionId, async (reload) => {
    const previous = repository.getSession(sessionId);
    if (!previous) throw new SessionNotFoundError();
    return workspaces.protectBinding(previous.projectId, previous.workDirectory, async () => {
      const assertIdle = () => {
        const loaded = registry.peek(sessionId);
        if (!loaded) return;
        if (loaded.isBusy) throw new SessionBusyError();
        const state = loaded.snapshot();
        if (state.steering.length || state.followUp.length) throw new SessionBusyError();
      };
      assertIdle();
      if (request.agentId) agents.getAgent(request.agentId);
      const projectId = request.projectId !== undefined ? request.projectId : previous.projectId;
      const selected =
        request.workDirectory !== undefined
          ? request.workDirectory
          : request.projectId !== undefined
            ? null
            : previous.workDirectory;
      const workspace = await workspaces.prepare(sessionId, projectId, selected);
      return workspaces.protectBinding(projectId, workspace.workDirectory, async () => {
        assertIdle();
        registry.assertProjectStable(projectId);
        workspaces.requireWorkspace(workspace);
        repository.updateSession(sessionId, {
          projectId,
          workDirectory: workspace.workDirectory,
          ...(request.agentId !== undefined ? { agentId: request.agentId } : {}),
          ...(request.permissionMode !== undefined
            ? { permissionMode: request.permissionMode }
            : {}),
          ...(request.sortOrder !== undefined
            ? { sortOrder: request.sortOrder }
            : projectId !== previous.projectId
              ? { sortOrder: repository.nextSortOrder(projectId) }
              : {}),
          ...(request.pinned !== undefined ? { pinned: request.pinned } : {}),
          ...(request.archived !== undefined ? { archived: request.archived } : {}),
        });
        try {
          await registry.unload(sessionId);
          return (await reload()).describe();
        } catch (error) {
          await registry.unload(sessionId).catch(() => undefined);
          repository.updateSession(sessionId, {
            projectId: previous.projectId,
            workDirectory: previous.workDirectory,
            agentId: previous.agentId,
            permissionMode: previous.permissionMode,
            sortOrder: previous.sortOrder,
            pinned: previous.pinned,
            archived: previous.archived,
          });
          throw error;
        }
      });
    });
  });
}

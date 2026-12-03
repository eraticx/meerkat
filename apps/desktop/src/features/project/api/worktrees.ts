import {
  createProjectWorktreeRequestSchema,
  createProjectWorktreeResponseSchema,
  listProjectWorktreesResponseSchema,
  previewWorktreeRemovalRequestSchema,
  previewWorktreeRemovalResponseSchema,
  projectWorkspaceQuerySchema,
  removeProjectWorktreeRequestSchema,
  type CreateProjectWorktreeRequest,
  type RemoveProjectWorktreeRequest,
} from "@meerkat/protocol";
import { request } from "@meerkat/local-client";

/** Adds a validated optional worktree selection while preserving existing query parameters. */
export function workspaceUrl(path: string, worktreePath?: string | null): string {
  const parsed = projectWorkspaceQuerySchema.parse(worktreePath ? { worktreePath } : {});
  if (!parsed.worktreePath) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ worktreePath: parsed.worktreePath })}`;
}

/** Discovers current Git entries and a suggested path; no directory is created. */
export async function listProjectWorktrees(projectId: string, signal?: AbortSignal) {
  const response = await request(
    `/api/projects/${encodeURIComponent(projectId)}/worktrees`,
    signal ? { signal } : undefined,
  );
  return listProjectWorktreesResponseSchema.parse(await response.json());
}

/** Explicitly creates a new branch/worktree; failures retain the caller's inputs. */
export async function createProjectWorktree(
  projectId: string,
  input: CreateProjectWorktreeRequest,
) {
  const response = await request(`/api/projects/${encodeURIComponent(projectId)}/worktrees`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(createProjectWorktreeRequestSchema.parse(input)),
  });
  return createProjectWorktreeResponseSchema.parse(await response.json()).worktree;
}

/** Reads blockers and a revision for the exact directory that the user intends to remove. */
export async function previewWorktreeRemoval(
  projectId: string,
  path: string,
  signal?: AbortSignal,
) {
  const response = await request(
    `/api/projects/${encodeURIComponent(projectId)}/worktrees/removal-preview`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(previewWorktreeRemovalRequestSchema.parse({ path })),
      ...(signal ? { signal } : {}),
    },
  );
  return previewWorktreeRemovalResponseSchema.parse(await response.json()).preview;
}

/** Removes the unchanged reviewed directory without deleting its Git branch. */
export async function removeProjectWorktree(
  projectId: string,
  input: RemoveProjectWorktreeRequest,
) {
  await request(`/api/projects/${encodeURIComponent(projectId)}/worktrees/remove`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(removeProjectWorktreeRequestSchema.parse(input)),
  });
}

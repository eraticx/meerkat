import { listSlashCommandsResponseSchema, type SlashCommandItem } from "@meerkat/protocol";

import { workspaceUrl } from "@/features/project/api/worktrees";
import { request } from "@meerkat/local-client";

/**
 * Loads the slash command catalog for the ordinary workspace or one project.
 *
 * @param projectId - Active project UUID, or null for global-only Skill discovery.
 * @param signal - Optional cancellation signal for a superseded workspace request.
 * @returns Internal, enabled MCP and effective Skill entries in display order.
 */
export async function listSlashCommands(
  projectId: string | null,
  signal?: AbortSignal,
  worktreePath?: string | null,
): Promise<SlashCommandItem[]> {
  const path = projectId
    ? `/api/slash-commands?projectId=${encodeURIComponent(projectId)}`
    : "/api/slash-commands";
  const response = await request(workspaceUrl(path, worktreePath), signal ? { signal } : undefined);
  return listSlashCommandsResponseSchema.parse(await response.json()).commands;
}

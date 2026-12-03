import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectWorktrees } from "@meerkat/protocol";
import { listProjectWorktrees } from "@/features/project/api/worktrees";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

/** Loads the current project's entries on demand, cancelling superseded requests on scope changes. */
export function useProjectWorktrees(projectId: string, enabled: boolean) {
  const [data, setData] = useState<ProjectWorktrees | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError(null);
    try {
      const next = await listProjectWorktrees(projectId, controller.signal);
      if (!controller.signal.aborted) setData(next);
    } catch (cause) {
      if (!controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [projectId]);
  useEffect(() => {
    if (enabled) void refresh();
    return () => pending.current?.abort();
  }, [enabled, refresh]);
  return { data, error, loading, refresh };
}

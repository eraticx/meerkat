import { useCallback, useEffect, useState } from "react";

import type { Project } from "@meerkat/protocol";

const STORAGE_KEY = "meerkat.chat.last-project-id";

/**
 * Remembers the current project selection for the next Desktop launch.
 *
 * @returns The project ID, its state setter, and a callback that clears unavailable project selections.
 * A null ID represents an independent Session; validation uses registered, unarchived projects.
 */
export function useLastProject() {
  const [projectId, setProjectId] = useState<string | null>(() =>
    window.localStorage.getItem(STORAGE_KEY),
  );

  useEffect(() => {
    if (projectId === null) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, projectId);
    }
  }, [projectId]);

  const validateProject = useCallback((projects: readonly Project[]) => {
    setProjectId((current) =>
      projects.some(({ id, archived }) => id === current && !archived) ? current : null,
    );
  }, []);

  return { projectId, setProjectId, validateProject };
}

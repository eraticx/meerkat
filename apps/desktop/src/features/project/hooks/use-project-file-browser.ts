import { useEffect, useRef, useState } from "react";
import type { Project, ProjectDirectoryPage, ProjectFile } from "@meerkat/protocol";

import { listProjectDirectory, searchProjectFiles } from "@/features/project/api/projects";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

/** Browser path normalization is display/navigation only; Backend owns all access checks. */
export function normalizeBrowserPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/$/, "");
}

/** Returns the last display component; a filesystem root keeps its original label. */
export function browserPathName(path: string): string {
  return normalizeBrowserPath(path).split("/").at(-1) || path;
}

/**
 * Keeps one browser Tab's location, search and selection independent of other Tabs.
 * Reads are paged/debounced, cancelled while hidden, and cached until explicit refresh or navigation.
 */
export function useProjectFileBrowser(
  project: Project | null,
  worktreePath: string | null,
  active: boolean,
) {
  const primaryPath = worktreePath ?? project?.rootPath ?? "";
  const roots = project
    ? [
        { reference: "", path: primaryPath },
        ...(project.additionalRootPaths ?? [])
          .filter((path) => normalizeBrowserPath(path) !== normalizeBrowserPath(primaryPath))
          .map((path) => ({ reference: path, path })),
      ]
    : [];
  const [location, setLocation] = useState({ root: "", path: "" });
  const [query, setQuery] = useState("");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const [listing, setListing] = useState<{ key: string; page: ProjectDirectoryPage } | null>(null);
  const [search, setSearch] = useState<{ key: string; files: ProjectFile[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const completedDirectory = useRef("");
  const completedSearch = useRef("");
  const searchQuery = query.trim();
  const directoryKey = JSON.stringify([location.path, revision]);
  const searchKey = JSON.stringify([searchQuery, revision]);
  const projectId = project?.id;
  const page = listing?.key === directoryKey ? listing.page : null;
  const files = search?.key === searchKey ? search.files : [];

  useEffect(() => {
    if (active) return;
    completedDirectory.current = "";
    completedSearch.current = "";
    setListing(null);
    setSearch(null);
    setOffset(0);
    setError(null);
    setLoading(false);
  }, [active]);

  useEffect(() => {
    if (!active || selectedPath) {
      setLoading(false);
      return;
    }
    if (!projectId || searchQuery) return;
    const requestKey = JSON.stringify([directoryKey, offset, retry]);
    if (completedDirectory.current === requestKey) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void listProjectDirectory(projectId, location.path, offset, controller.signal, worktreePath)
      .then((next) => {
        if (controller.signal.aborted) return;
        completedDirectory.current = requestKey;
        setListing((current) => ({
          key: directoryKey,
          page: {
            ...next,
            entries:
              offset && current?.key === directoryKey
                ? [
                    ...new Map(
                      [...current.page.entries, ...next.entries].map((entry) => [
                        entry.path,
                        entry,
                      ]),
                    ).values(),
                  ]
                : next.entries,
          },
        }));
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    projectId,
    worktreePath,
    active,
    location.path,
    directoryKey,
    offset,
    retry,
    searchQuery,
    selectedPath,
  ]);

  useEffect(() => {
    if (!active || selectedPath) {
      setLoading(false);
      return;
    }
    if (!projectId || !searchQuery) return;
    const requestKey = JSON.stringify([searchKey, retry]);
    if (completedSearch.current === requestKey) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const timeout = window.setTimeout(() => {
      void searchProjectFiles(projectId, searchQuery, controller.signal, worktreePath)
        .then((next) => {
          if (controller.signal.aborted) return;
          completedSearch.current = requestKey;
          setSearch({ key: searchKey, files: next });
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 150);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [projectId, worktreePath, active, searchQuery, searchKey, selectedPath, retry]);

  const navigate = (path: string) => {
    const normalized = normalizeBrowserPath(path);
    const root =
      [...roots]
        .filter(
          (candidate) =>
            candidate.reference &&
            (normalized === normalizeBrowserPath(candidate.reference) ||
              normalized.startsWith(`${normalizeBrowserPath(candidate.reference)}/`)),
        )
        .sort((left, right) => right.reference.length - left.reference.length)[0]?.reference ?? "";
    setLocation({ root, path });
    setOffset(0);
    setQuery("");
    setSelectedPath(null);
    setError(null);
  };
  const root = roots.find((candidate) => candidate.reference === location.root) ?? roots[0];
  const relativePath = location.root
    ? normalizeBrowserPath(location.path)
        .slice(normalizeBrowserPath(location.root).length)
        .replace(/^\//, "")
    : location.path;
  const parts = relativePath.split("/").filter(Boolean);
  const breadcrumbs = [
    { label: root ? browserPathName(root.path) : "", path: location.root },
    ...parts.map((label, index) => ({
      label,
      path: [normalizeBrowserPath(location.root), ...parts.slice(0, index + 1)]
        .filter(Boolean)
        .join("/"),
    })),
  ];

  return {
    roots,
    location,
    breadcrumbs,
    page,
    files,
    query,
    searchQuery,
    selectedPath,
    revision,
    loading,
    error,
    navigate,
    setQuery: (value: string) => {
      setQuery(value);
      setError(null);
    },
    select: (file: ProjectFile) => {
      if (file.kind === "directory") navigate(file.path);
      else setSelectedPath(file.path);
    },
    back: () => setSelectedPath(null),
    refresh: () => {
      setOffset(0);
      setRevision((value) => value + 1);
      setError(null);
    },
    retry: () => setRetry((value) => value + 1),
    loadMore: () => {
      if (!loading && page?.nextOffset !== null && page?.nextOffset !== undefined)
        setOffset(page.nextOffset);
    },
  };
}

import { asc, eq, max } from "drizzle-orm";

import { projectSchema, type Project } from "@meerkat/protocol";

import type { MeerkatDatabase } from "../storage/database.js";
import { projectTable, videoProjectTable } from "../storage/schema.js";

interface ProjectRow {
  project: typeof projectTable.$inferSelect;
  video: typeof videoProjectTable.$inferSelect | null;
}

/** 项目登记与工作区管理共用的 SQLite 项目存储。 */
export class ProjectRepository {
  public constructor(private readonly database: MeerkatDatabase) {}

  /** Returns all projects, including archived records, in persisted display order. */
  public list(): Project[] {
    return this.database.orm
      .select({ project: projectTable, video: videoProjectTable })
      .from(projectTable)
      .leftJoin(videoProjectTable, eq(videoProjectTable.projectId, projectTable.id))
      .orderBy(asc(projectTable.sortOrder), asc(projectTable.createdAt), asc(projectTable.id))
      .all()
      .map(toProject);
  }

  /** Returns the project with the given stable ID, or null when it has been removed. */
  public get(projectId: string): Project | null {
    const row = this.database.orm
      .select({ project: projectTable, video: videoProjectTable })
      .from(projectTable)
      .leftJoin(videoProjectTable, eq(videoProjectTable.projectId, projectTable.id))
      .where(eq(projectTable.id, projectId))
      .get();
    return row ? toProject(row) : null;
  }

  /** Looks up an already canonical primary directory; does not access the filesystem. */
  public findByRootPath(rootPath: string): Project | null {
    const row = this.database.orm
      .select({ project: projectTable, video: videoProjectTable })
      .from(projectTable)
      .leftJoin(videoProjectTable, eq(videoProjectTable.projectId, projectTable.id))
      .where(eq(projectTable.directory, rootPath))
      .get();
    return row ? toProject(row) : null;
  }

  /** Atomically appends a validated project and its video defaults; duplicate IDs or directories throw. */
  public create(value: Project): Project {
    const project = projectSchema.parse(value);
    return this.database.orm.transaction((transaction) => {
      const last = transaction
        .select({ order: max(projectTable.sortOrder) })
        .from(projectTable)
        .get();
      const row = transaction
        .insert(projectTable)
        .values({ ...toProjectValues(project), sortOrder: (last?.order ?? -1) + 1 })
        .returning()
        .get();
      const video = writeVideoProject(transaction, project);
      return toProject({ project: row, video });
    });
  }

  /** Atomically replaces project metadata and video defaults, retaining order; returns null if missing. */
  public update(value: Project): Project | null {
    const project = projectSchema.parse(value);
    return this.database.orm.transaction((transaction) => {
      const row = transaction
        .update(projectTable)
        .set(toProjectValues(project))
        .where(eq(projectTable.id, project.id))
        .returning()
        .get();
      if (!row) return null;
      const video = writeVideoProject(transaction, project);
      return toProject({ project: row, video });
    });
  }

  /**
   * Atomically saves the complete project order, including archived projects.
   * Returns false without writing when IDs are stale, missing or duplicated.
   */
  public reorder(projectIds: readonly string[]): boolean {
    return this.database.orm.transaction((transaction) => {
      const current = transaction.select({ id: projectTable.id }).from(projectTable).all();
      const submitted = new Set(projectIds);
      if (
        current.length !== projectIds.length ||
        submitted.size !== projectIds.length ||
        current.some(({ id }) => !submitted.has(id))
      )
        return false;
      for (const [sortOrder, id] of projectIds.entries()) {
        transaction.update(projectTable).set({ sortOrder }).where(eq(projectTable.id, id)).run();
      }
      return true;
    });
  }

  /** Deletes the parent and cascades video metadata; existing Session references reject deletion. */
  public delete(projectId: string): void {
    this.database.orm.delete(projectTable).where(eq(projectTable.id, projectId)).run();
  }
}

/** Maps validated common metadata; video defaults are persisted in the same transaction separately. */
function toProjectValues(project: Project): typeof projectTable.$inferInsert {
  return {
    id: project.id,
    name: project.name,
    type: project.type,
    directory: project.rootPath,
    additionalDirectories: project.additionalRootPaths ?? [],
    archived: project.archived,
    pinned: project.pinned,
    createdAt: new Date(project.createdAt),
  };
}

/** Maintains the one-to-one extension inside the parent mutation's transaction. */
function writeVideoProject(
  database: Pick<MeerkatDatabase["orm"], "insert" | "delete">,
  project: Project,
): typeof videoProjectTable.$inferSelect | null {
  if (!project.videoConfig) {
    database.delete(videoProjectTable).where(eq(videoProjectTable.projectId, project.id)).run();
    return null;
  }
  const values = {
    projectId: project.id,
    aspectRatio: project.videoConfig.aspectRatio,
    stylePreset: project.videoConfig.stylePreset,
  };
  return database
    .insert(videoProjectTable)
    .values(values)
    .onConflictDoUpdate({
      target: videoProjectTable.projectId,
      set: { aspectRatio: values.aspectRatio, stylePreset: values.stylePreset },
    })
    .returning()
    .get();
}

/** Reassembles the public contract and rejects missing or unexpected video extensions. */
function toProject({ project: row, video }: ProjectRow): Project {
  return projectSchema.parse({
    id: row.id,
    name: row.name,
    type: row.type,
    rootPath: row.directory,
    ...(row.additionalDirectories.length ? { additionalRootPaths: row.additionalDirectories } : {}),
    ...(video
      ? { videoConfig: { aspectRatio: video.aspectRatio, stylePreset: video.stylePreset } }
      : {}),
    archived: row.archived,
    pinned: row.pinned,
    createdAt: row.createdAt.toISOString(),
  });
}

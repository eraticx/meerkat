import { createHash } from "node:crypto";
import { open, readFile, readdir, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import {
  parseFrontmatter,
  type Skill as PiSkill,
  type SkillFrontmatter,
} from "@earendil-works/pi-coding-agent";

import { skillNameSchema } from "@meerkat/protocol";

const MAX_SKILL_BYTES = 256 * 1024;
const MAX_FRONTMATTER_BYTES = 32 * 1024;
const MAX_SKILLS_PER_SOURCE = 200;
const MAX_DESCRIPTION_LENGTH = 1_024;

interface SkillMetadata {
  name: string;
  description: string;
  disableModelInvocation: boolean;
}

/** Lightweight Skill metadata used by catalogs without loading the instruction body. */
export interface SkillDescriptor {
  name: string;
  description: string;
  source: "global" | "project";
  path: string;
  baseDir: string;
  disableModelInvocation: boolean;
  size: number;
  modifiedAtMs: number;
}

/** One validated Skill loaded from a declared global or project directory. */
export interface LoadedSkill extends SkillDescriptor {
  content: string;
  /** SHA-256 of the complete validated SKILL.md used to bind paginated reads. */
  fingerprint: string;
}

/** Discovers user-authored SKILL.md files without following paths outside declared roots. */
export class SkillService {
  /**
   * @param globalSkillDirectories - Global Skill roots ordered by ascending precedence, so a
   *   later directory overrides equally named Skills discovered in an earlier one. Missing
   *   directories are skipped rather than treated as errors.
   */
  public constructor(private readonly globalSkillDirectories: readonly string[]) {}

  /**
   * Lists valid Skills for one workspace, with project-local definitions overriding global names.
   *
   * @param projectRoot - Canonical project root, or null for the ordinary workspace.
   * @returns Validated Skills sorted by name.
   */
  public async listSkills(projectRoot: string | null): Promise<SkillDescriptor[]> {
    const globalSources = await Promise.all(
      this.globalSkillDirectories.map((directory) => readSkillsDirectory(directory, "global")),
    );
    const skills = new Map<string, SkillDescriptor>();
    for (const source of globalSources) {
      for (const skill of source) skills.set(skill.name, skill);
    }
    if (projectRoot) {
      const projectSkills = await readSkillsDirectory(
        join(projectRoot, ".agents", "skills"),
        "project",
      );
      for (const skill of projectSkills) skills.set(skill.name, skill);
    }
    return [...skills.values()].sort((left, right) => compareNames(left.name, right.name));
  }

  /**
   * Loads the complete contents of one descriptor from the same discovery snapshot.
   *
   * @param descriptor - Previously discovered effective Skill metadata.
   * @returns The validated Skill body and its content fingerprint.
   * @throws When the file changed, became invalid or exceeded the size limit after discovery.
   */
  public async loadSkill(descriptor: SkillDescriptor): Promise<LoadedSkill> {
    return loadSkill(descriptor);
  }
}

/**
 * Converts an effective descriptor into Pi's metadata-only Skill catalog entry.
 *
 * @param descriptor - Validated metadata from the effective Skill catalog.
 * @returns Pi metadata with the same path, invocation policy and resource base directory.
 */
export function toPiSkill(descriptor: SkillDescriptor): PiSkill {
  return {
    name: descriptor.name,
    description: descriptor.description,
    filePath: descriptor.path,
    baseDir: descriptor.baseDir,
    sourceInfo: {
      path: descriptor.path,
      source: descriptor.source,
      scope: descriptor.source === "project" ? "project" : "user",
      origin: "top-level",
      baseDir: descriptor.baseDir,
    },
    disableModelInvocation: descriptor.disableModelInvocation,
  };
}

async function readSkillsDirectory(
  directory: string,
  source: SkillDescriptor["source"],
): Promise<SkillDescriptor[]> {
  let canonicalDirectory: string;
  try {
    canonicalDirectory = await realpath(directory);
  } catch {
    return [];
  }

  let entries;
  try {
    entries = await readdir(canonicalDirectory, { withFileTypes: true });
  } catch {
    return [];
  }

  const skills: SkillDescriptor[] = [];
  for (const entry of entries.sort((left, right) => compareNames(left.name, right.name))) {
    if (skills.length >= MAX_SKILLS_PER_SOURCE || !entry.isDirectory()) continue;
    const skill = await readSkill(canonicalDirectory, entry.name, source);
    if (skill) skills.push(skill);
  }
  return skills;
}

async function readSkill(
  directory: string,
  directoryName: string,
  source: SkillDescriptor["source"],
): Promise<SkillDescriptor | null> {
  try {
    const skillFile = await realpath(join(directory, directoryName, "SKILL.md"));
    if (!isWithinDirectory(directory, skillFile)) return null;
    const fileStat = await stat(skillFile);
    if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > MAX_SKILL_BYTES) return null;
    const metadata = await readSkillMetadata(skillFile, fileStat.size);
    if (!metadata || metadata.name !== directoryName) return null;
    return {
      ...metadata,
      source,
      path: skillFile,
      baseDir: dirname(skillFile),
      size: fileStat.size,
      modifiedAtMs: fileStat.mtimeMs,
    };
  } catch {
    return null;
  }
}

async function loadSkill(descriptor: SkillDescriptor): Promise<LoadedSkill> {
  const fileStat = await stat(descriptor.path);
  if (
    !fileStat.isFile() ||
    fileStat.size !== descriptor.size ||
    fileStat.mtimeMs !== descriptor.modifiedAtMs
  ) {
    throw new Error("Skill 文件在读取前已发生变化，请重新发现 Skill。 ");
  }
  const content = await readFile(descriptor.path, "utf8");
  if (Buffer.byteLength(content) > MAX_SKILL_BYTES) {
    throw new Error("Skill 文件超过允许大小。 ");
  }
  const metadata = parseSkillMetadata(content);
  if (!metadata || metadata.name !== descriptor.name) {
    throw new Error("Skill 文件格式无效或内容已变化。 ");
  }
  return {
    ...descriptor,
    ...metadata,
    content,
    fingerprint: createHash("sha256").update(content).digest("hex"),
  };
}

async function readSkillMetadata(skillFile: string, size: number): Promise<SkillMetadata | null> {
  const handle = await open(skillFile, "r");
  try {
    const buffer = Buffer.alloc(Math.min(size, MAX_FRONTMATTER_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return parseSkillMetadata(buffer.subarray(0, bytesRead).toString("utf8"));
  } finally {
    await handle.close();
  }
}

function parseSkillMetadata(content: string): SkillMetadata | null {
  const { frontmatter } = parseFrontmatter<SkillFrontmatter>(content);
  const name = typeof frontmatter.name === "string" ? frontmatter.name : undefined;
  const description =
    typeof frontmatter.description === "string" ? frontmatter.description.trim() : undefined;
  if (
    !name ||
    !skillNameSchema.safeParse(name).success ||
    !description ||
    description.length > MAX_DESCRIPTION_LENGTH ||
    (frontmatter["disable-model-invocation"] !== undefined &&
      typeof frontmatter["disable-model-invocation"] !== "boolean")
  ) {
    return null;
  }
  return {
    name,
    description,
    disableModelInvocation: frontmatter["disable-model-invocation"] === true,
  };
}

function isWithinDirectory(root: string, candidate: string): boolean {
  const child = relative(root, candidate);
  return child !== "" && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function compareNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import {
  createDefaultMeerkatConfig,
  meerkatConfigSchema,
  type MeerkatConfig,
} from "./config-schema.js";

export { createDefaultMeerkatConfig, meerkatConfigSchema } from "./config-schema.js";
export type { MeerkatConfig } from "./config-schema.js";

/** Signals invalid JSON, an unsupported config version or inconsistent provider/model values. */
export class InvalidMeerkatConfigError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "InvalidMeerkatConfigError";
  }
}

/**
 * Reads a v1 configuration without migrating or overwriting incompatible files.
 * @param configFile - Absolute path to `meerkat.json`.
 * @returns Validated configuration with explicit provider categories.
 * @throws {InvalidMeerkatConfigError} For invalid JSON, unsupported versions or invalid fields.
 */
export async function readMeerkatConfig(configFile: string): Promise<MeerkatConfig> {
  const source = await readFile(configFile, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(source) as unknown;
  } catch (cause) {
    throw new InvalidMeerkatConfigError("meerkat.json is not valid JSON.", { cause });
  }
  return parseCurrentConfig(value);
}

/**
 * Creates default v1 settings only when no configuration file exists.
 * @param configFile - Absolute path whose parent directory already exists.
 * @returns The newly created or existing validated configuration.
 * @throws {InvalidMeerkatConfigError} For unsupported or invalid existing files, left untouched.
 */
export async function initializeMeerkatConfig(configFile: string): Promise<MeerkatConfig> {
  const config = createDefaultMeerkatConfig();
  try {
    await writeFile(configFile, serializeConfig(config), {
      encoding: "utf8",
      flag: "wx",
      flush: true,
      mode: 0o600,
    });
    return config;
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      return readMeerkatConfig(configFile);
    }
    throw error;
  }
}

/**
 * Validates and atomically replaces the user-editable v1 configuration.
 * @param configFile - Absolute path whose parent directory already exists.
 * @param value - Untrusted configuration; other versions and missing provider types are rejected.
 * @returns The normalized configuration persisted with mode `0600`.
 * @throws {InvalidMeerkatConfigError} When configuration validation fails, before writing any file.
 */
export async function writeMeerkatConfig(
  configFile: string,
  value: unknown,
): Promise<MeerkatConfig> {
  const config = parseCurrentConfig(value);
  const temporaryFile = join(
    dirname(configFile),
    `.${basename(configFile)}.${process.pid}.${randomUUID().replaceAll("-", "")}.tmp`,
  );
  await writeFile(temporaryFile, serializeConfig(config), {
    encoding: "utf8",
    flag: "wx",
    flush: true,
    mode: 0o600,
  });
  try {
    await rename(temporaryFile, configFile);
  } finally {
    await rm(temporaryFile, { force: true });
  }
  return config;
}

function parseCurrentConfig(value: unknown): MeerkatConfig {
  if (
    typeof value === "object" &&
    value !== null &&
    "schemaVersion" in value &&
    value.schemaVersion !== 1
  ) {
    throw new InvalidMeerkatConfigError(
      "meerkat.json 配置版本不兼容，当前仅支持 v1。请使用当前版本重新创建配置。",
    );
  }
  const result = meerkatConfigSchema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues
    .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
    .join("; ");
  throw new InvalidMeerkatConfigError(`meerkat.json does not match schema version 1: ${issues}`);
}

function serializeConfig(config: MeerkatConfig): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { compactUuidSchema, modelReferenceSchema } from "@meerkat/protocol";

import { getLogger } from "../logging.js";
import {
  createDefaultMeerkatConfig,
  meerkatConfigSchema,
  modelProviderConfigSchema,
  type MeerkatConfig,
} from "./config-schema.js";

export { createDefaultMeerkatConfig, meerkatConfigSchema } from "./config-schema.js";
export type { MeerkatConfig } from "./config-schema.js";

const log = getLogger("storage.config");

/** 有效运行配置与保存时需要一并保留的原始提供商条目。 */
export interface LoadedMeerkatConfig {
  readonly config: MeerkatConfig;
  readonly unavailableProviders: ReadonlyMap<string, unknown>;
}

/** Signals invalid JSON, an unsupported config version or inconsistent provider/model values. */
export class InvalidMeerkatConfigError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "InvalidMeerkatConfigError";
  }
}

/**
 * 读取 v1 配置，按当前校验结果加载提供商。
 * @param configFile `meerkat.json` 的绝对路径。
 * @returns 有效配置及未加载的原始提供商条目。
 * @throws {InvalidMeerkatConfigError} JSON、版本或配置其他部分无法解析时。
 */
export async function readMeerkatConfig(configFile: string): Promise<LoadedMeerkatConfig> {
  const source = await readFile(configFile, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(source) as unknown;
  } catch (cause) {
    throw new InvalidMeerkatConfigError("meerkat.json is not valid JSON.", { cause });
  }
  const loaded = loadCurrentConfig(value);
  if (loaded.unavailableProviders.size > 0) {
    log.warn("Some model provider configurations could not be loaded", {
      providerCount: loaded.unavailableProviders.size,
    });
  }
  return loaded;
}

/**
 * 配置文件缺失时创建默认 v1 配置，已有文件按读取规则加载。
 * @param configFile 配置文件的绝对路径，父目录须已存在。
 * @returns 有效配置及未加载的原始提供商条目。
 * @throws {InvalidMeerkatConfigError} JSON、版本或配置其他部分无法解析时。
 */
export async function initializeMeerkatConfig(configFile: string): Promise<LoadedMeerkatConfig> {
  const config = createDefaultMeerkatConfig();
  try {
    await writeFile(configFile, serializeConfig(config), {
      encoding: "utf8",
      flag: "wx",
      flush: true,
      mode: 0o600,
    });
    return { config, unavailableProviders: new Map() };
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      return readMeerkatConfig(configFile);
    }
    throw error;
  }
}

/**
 * 校验运行配置，并将其与未加载的条目一同原子保存。
 * @param configFile 配置文件的绝对路径，父目录须已存在。
 * @param value 待校验的运行配置。
 * @param unavailableProviders 读取配置时保留的原始提供商条目。
 * @returns 可继续使用的已校验配置。
 * @throws {InvalidMeerkatConfigError} 运行配置不合法时在写入前抛错。
 */
export async function writeMeerkatConfig(
  configFile: string,
  value: unknown,
  unavailableProviders: ReadonlyMap<string, unknown>,
): Promise<MeerkatConfig> {
  const config = parseCurrentConfig(value);
  if (Object.keys(config.models.providers).some((id) => unavailableProviders.has(id))) {
    throw new InvalidMeerkatConfigError("提供商 ID 与未加载的条目冲突。");
  }
  const stored = {
    ...config,
    models: {
      ...config.models,
      providers: { ...Object.fromEntries(unavailableProviders), ...config.models.providers },
    },
  };
  const temporaryFile = join(
    dirname(configFile),
    `.${basename(configFile)}.${process.pid}.${randomUUID().replaceAll("-", "")}.tmp`,
  );
  await writeFile(temporaryFile, serializeConfig(stored), {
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

/** 加载可用的提供商，并将失效的模型选择投影为空。 */
function loadCurrentConfig(value: unknown): LoadedMeerkatConfig {
  const unavailableProviders = new Map<string, unknown>();
  const models = isJsonObject(value) ? value["models"] : undefined;
  const entries = isJsonObject(models) ? models["providers"] : undefined;
  if (
    !isJsonObject(value) ||
    value["schemaVersion"] !== 1 ||
    !isJsonObject(models) ||
    !isJsonObject(entries)
  ) {
    return { config: parseCurrentConfig(value), unavailableProviders };
  }

  const providers: MeerkatConfig["models"]["providers"] = {};
  for (const [id, entry] of Object.entries(entries)) {
    const provider = modelProviderConfigSchema.safeParse(entry);
    if (provider.success && compactUuidSchema.safeParse(id).success) {
      providers[id] = provider.data;
    } else {
      unavailableProviders.set(id, entry);
    }
  }
  const config = parseCurrentConfig({
    ...value,
    models: {
      ...models,
      providers,
      lastUsed: clearUnavailableReference(models["lastUsed"], providers),
      quick: clearUnavailableReference(models["quick"], providers),
    },
  });
  return { config, unavailableProviders };
}

function clearUnavailableReference(
  value: unknown,
  providers: MeerkatConfig["models"]["providers"],
): unknown {
  const reference = modelReferenceSchema.safeParse(value);
  if (!reference.success) return value;
  const { providerId, modelId } = reference.data;
  const provider = providers[providerId];
  return provider?.type === "chat" && provider.models[modelId] ? reference.data : null;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function serializeConfig(config: unknown): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

import { randomUUID } from "node:crypto";

import { unavailableModelProviderSchema, type UnavailableModelProvider } from "@meerkat/protocol";

import { writeMeerkatConfig, type LoadedMeerkatConfig, type MeerkatConfig } from "./config.js";

/** 原始配置键用于持久化，管理接口通过独立 ID 访问条目。 */
interface UnavailableProviderEntry {
  readonly key: string;
  readonly value: unknown;
}

/** Serializes all in-process updates to the shared `meerkat.json` configuration. */
export class MeerkatConfigStore {
  private pendingMutation: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(previous: MeerkatConfig, current: MeerkatConfig) => void>();
  private config: MeerkatConfig;
  private readonly unavailableProviders = new Map<string, UnavailableProviderEntry>();

  public constructor(
    private readonly configFile: string,
    loaded: LoadedMeerkatConfig,
  ) {
    this.config = loaded.config;
    for (const [key, value] of loaded.unavailableProviders) {
      let id: string;
      do {
        id = randomUUID().replaceAll("-", "");
      } while (this.unavailableProviders.has(id));
      this.unavailableProviders.set(id, { key, value });
    }
  }

  /** @returns The latest validated in-memory configuration snapshot. */
  public get(): MeerkatConfig {
    return this.config;
  }

  /** @returns 无法加载的配置在管理页使用的删除 ID 和可显示名称。 */
  public listUnavailableProviders(): UnavailableModelProvider[] {
    return Array.from(this.unavailableProviders, ([id, { value }]) => {
      const name =
        typeof value === "object" && value !== null && "name" in value ? value.name : null;
      const parsed = unavailableModelProviderSchema.shape.name.safeParse(name);
      return { id, name: parsed.success ? parsed.data : null };
    });
  }

  /**
   * 持久化一次删除，写入成功后移除内存条目。
   * @param id 管理列表返回的删除 ID。
   * @returns 已删除时为 true，找不到条目时为 false。
   * @throws 配置保存失败时抛出文件写入错误。
   */
  public deleteUnavailableProvider(id: string): Promise<boolean> {
    return this.enqueueMutation(async () => {
      const entry = this.unavailableProviders.get(id);
      if (!entry) return false;
      const remaining = this.unavailableProviderValues();
      remaining.delete(entry.key);
      await writeMeerkatConfig(this.configFile, this.config, remaining);
      this.unavailableProviders.delete(id);
      return true;
    });
  }

  /** Registers a synchronous post-save observer; it must handle failures by fencing its own runtime. */
  public subscribe(
    listener: (previous: MeerkatConfig, current: MeerkatConfig) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Atomically applies one update against the latest configuration snapshot.
   *
   * @param update - Pure updater that must preserve unrelated configuration sections.
   * @returns The validated configuration persisted after this update.
   */
  public update(update: (current: MeerkatConfig) => MeerkatConfig): Promise<MeerkatConfig> {
    return this.enqueueMutation(async () => {
      const next = update(this.config);
      if (next === this.config) return this.config;
      const previous = this.config;
      this.config = await writeMeerkatConfig(
        this.configFile,
        next,
        this.unavailableProviderValues(),
      );
      for (const listener of this.listeners) listener(previous, this.config);
      return this.config;
    });
  }

  private unavailableProviderValues(): Map<string, unknown> {
    return new Map(
      Array.from(this.unavailableProviders.values(), ({ key, value }) => [key, value]),
    );
  }

  private enqueueMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const result = this.pendingMutation.then(mutation);
    this.pendingMutation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

import { writeMeerkatConfig, type MeerkatConfig } from "./config.js";

/** Serializes all in-process updates to the shared `meerkat.json` configuration. */
export class MeerkatConfigStore {
  private pendingMutation: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(previous: MeerkatConfig, current: MeerkatConfig) => void>();

  public constructor(
    private readonly configFile: string,
    private config: MeerkatConfig,
  ) {}

  /** @returns The latest validated in-memory configuration snapshot. */
  public get(): MeerkatConfig {
    return this.config;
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
    const result = this.pendingMutation.then(async () => {
      const next = update(this.config);
      if (next === this.config) return this.config;
      const previous = this.config;
      this.config = await writeMeerkatConfig(this.configFile, next);
      for (const listener of this.listeners) listener(previous, this.config);
      return this.config;
    });
    this.pendingMutation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

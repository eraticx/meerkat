import {
  sessionCompactionSettingsSchema,
  type SessionCompactionSettings,
  type UpdateSessionCompactionSettingsRequest,
} from "@meerkat/protocol";

import type { MeerkatConfigStore } from "../storage/config-store.js";

/** Owns the global automatic-compaction preference without introducing Session persistence. */
export class SessionCompactionSettingsService {
  public constructor(private readonly config: MeerkatConfigStore) {}

  /** @returns The latest validated global compaction preference. */
  public getSettings(): SessionCompactionSettings {
    return sessionCompactionSettingsSchema.parse(this.config.get().sessionCompaction);
  }

  /**
   * Persists a replacement while preserving unrelated global settings.
   * @param settings - Complete global trigger preference, validated before writing.
   * @returns The setting confirmed by the shared configuration store after the atomic save.
   * @throws If validation or configuration persistence fails.
   */
  public async updateSettings(
    settings: UpdateSessionCompactionSettingsRequest,
  ): Promise<SessionCompactionSettings> {
    const saved = await this.config.update((current) => ({
      ...current,
      sessionCompaction: sessionCompactionSettingsSchema.parse(settings),
    }));
    return sessionCompactionSettingsSchema.parse(saved.sessionCompaction);
  }
}

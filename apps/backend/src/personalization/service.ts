import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { MAX_PERSONALIZATION_CONTENT_BYTES } from "@meerkat/protocol";

/** Indicates that the environment-wide AGENTS.md cannot be read or written safely. */
export class PersonalizationFileError extends Error {
  /**
   * @param message - User-safe explanation without exposing the absolute file path.
   * @param options - Optional underlying filesystem failure.
   */
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PersonalizationFileError";
  }
}

/** Indicates that AGENTS.md content exceeds the supported UTF-8 byte limit. */
export class PersonalizationContentTooLargeError extends Error {}

/** Reads and atomically replaces the active environment's global AGENTS.md. */
export class PersonalizationService {
  /** @param filePath - Absolute AGENTS.md path below the active Meerkat data root. */
  public constructor(private readonly filePath: string) {}

  /**
   * @returns The exact persisted file content, or an empty string when the file is absent.
   * @throws {PersonalizationFileError} When the path is not a readable regular file.
   * @throws {PersonalizationContentTooLargeError} When content exceeds 32 KiB.
   */
  public async getSettings(): Promise<string> {
    let fileStat;
    try {
      fileStat = await stat(this.filePath);
    } catch (error) {
      if (isMissingFile(error)) return "";
      throw new PersonalizationFileError("无法读取个性化设置。", { cause: error });
    }

    if (!fileStat.isFile()) {
      throw new PersonalizationFileError("个性化设置文件必须是普通文件。");
    }
    if (fileStat.size > MAX_PERSONALIZATION_CONTENT_BYTES) {
      throw new PersonalizationContentTooLargeError();
    }

    try {
      const content = await readFile(this.filePath, "utf8");
      requireSupportedSize(content);
      return content;
    } catch (error) {
      if (error instanceof PersonalizationContentTooLargeError) throw error;
      throw new PersonalizationFileError("无法读取个性化设置。", { cause: error });
    }
  }

  /**
   * Atomically replaces the complete global AGENTS.md content with mode `0600`.
   *
   * @param content - Exact UTF-8 text to persist, including whitespace and line endings.
   * @returns The persisted content.
   * @throws {PersonalizationContentTooLargeError} When content exceeds 32 KiB.
   * @throws {PersonalizationFileError} When the file cannot be replaced.
   */
  public async updateSettings(content: string): Promise<string> {
    requireSupportedSize(content);
    const temporaryFile = join(
      dirname(this.filePath),
      `.${basename(this.filePath)}.${process.pid}.${randomUUID().replaceAll("-", "")}.tmp`,
    );
    try {
      await writeFile(temporaryFile, content, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporaryFile, this.filePath);
      return content;
    } catch (error) {
      throw new PersonalizationFileError("无法保存个性化设置。", { cause: error });
    } finally {
      await rm(temporaryFile, { force: true });
    }
  }
}

function requireSupportedSize(content: string): void {
  if (Buffer.byteLength(content, "utf8") > MAX_PERSONALIZATION_CONTENT_BYTES) {
    throw new PersonalizationContentTooLargeError();
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

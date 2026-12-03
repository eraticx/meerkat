import type { NativeToolDefinition } from "@meerkat/tool-execution";

/** An actual file write or verified removal; unavailable text is distinct from an absent file. */
export interface NativeFileMutation {
  readonly toolCallId: string;
  readonly toolName: "edit" | "write" | "bash";
  readonly path: string;
  /** Null means absent; undefined means present but its text could not be captured. */
  readonly before: string | null | undefined;
  readonly after: string | null;
  readonly diffUnavailableReason?: "binary" | "too-large" | "unreadable" | "capture-limit";
  /** Candidate discovery stopped at a bound; the recorded files may be incomplete. */
  readonly captureTruncated?: boolean;
}

/** Receives settled filesystem facts, including mutations followed by failure or cancellation. */
export type NativeFileMutationObserver = (mutation: NativeFileMutation) => void;

/** Filesystem hooks used by Pi's public read/edit definitions. */
export interface NativeFileReadOperations {
  readFile(path: string): Promise<Buffer>;
  access(path: string): Promise<void>;
}

/** Native edit keeps its matching/diff logic while Meerkat guards the final write. */
export interface NativeFileEditOperations extends NativeFileReadOperations {
  writeFile(path: string, content: string): Promise<void>;
}

/** Native write delegates parent creation and final writes to the application boundary. */
export interface NativeFileWriteOperations {
  writeFile(path: string, content: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}

/**
 * Pi factories supplied by Backend through the shared ToolDefinition contract.
 * Keeps Pi's application runtime dependency out of this reusable package.
 */
export interface NativeFileToolFactories {
  read(operations: NativeFileReadOperations): NativeToolDefinition;
  edit(operations: NativeFileEditOperations): NativeToolDefinition;
  write(operations: NativeFileWriteOperations): NativeToolDefinition;
  /** Serializes a command's snapshot and execution with Pi's writes to the same canonical file. */
  withMutationQueue<T>(path: string, action: () => Promise<T>): Promise<T>;
  /** Uses Pi's image detector to choose text validation and size limits. */
  detectImage(path: string): Promise<string | null | undefined>;
}

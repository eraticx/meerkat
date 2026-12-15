import {
  createCodemodeExtension,
  type AgentToolResult,
  type ExtensionAPI,
  type InlineExtension,
  type SessionEntry,
  type ToolDefinition,
  type ToolLoadout,
  type ToolLoadoutChanges,
} from "@earendil-works/pi-coding-agent";
import { createRegisteredToolDefinition, type ToolExecutionService } from "@meerkat/tool-execution";

const CODEMODE_TOOL_NAME = "codemode";
const CODEMODE_STORE_ENTRY_TYPE = "codemode-store";
const MAX_STORE_VALUE_CHARS = 256 * 1024;
const MAX_STORE_TOTAL_CHARS = 1024 * 1024;
const MAX_DIAGNOSTIC_KEYS = 20;
const MAX_DIAGNOSTIC_KEY_PREVIEW_CHARS = 120;

const DEFAULT_STORE_GLOBAL_PATTERNS = [
  "- `store(key, value)` and `load(key)` keep JSON values across codemode calls.",
  "`store(key, value)`/`load(key)` across calls",
] as const;
const AUGMENTED_STORE_NOTE =
  "Store bounds: `store(key, value)`/`load(key)` keep small JSON state on this session branch (max 256 Ki JSON chars per value, 1 Mi total; keys cannot be enumerated and are cleared on session compaction). Reserve `store()` for IDs, cursors, or short summaries, delete finished keys with `store(key, undefined)`, and keep large data in script variables or write it to a file with a tool.";
const COMPACT_STORE_INLINE_REPLACEMENT =
  "`store(key, value)`/`load(key)` for small branch state (256 Ki/value, 1 Mi total; cleared on compaction; delete finished keys with `store(key, undefined)`)";

const STORE_LIMIT_ERROR_PATTERN =
  /RangeError:\s*(?:store is full:|store\([^\n]*\) value has \d+ characters of JSON, more than the limit of \d+\.)/;

interface CodemodeStoreEntryData {
  readonly set: Record<string, unknown>;
  readonly delete: readonly string[];
}

interface CodemodeStoreKeyUsage {
  readonly key: string;
  readonly totalChars: number;
  readonly valueChars: number;
}

interface CodemodeStoreUsage {
  readonly totalChars: number;
  readonly keys: readonly CodemodeStoreKeyUsage[];
}

/**
 * Registers native, lazily executed Codemode with Meerkat store governance and authorization.
 * Models remain disabled; execution keeps Pi loadout/discovery metadata, appends store usage
 * diagnostics on store quota errors, and clears stale branch store keys after session compaction.
 *
 * @param execution - Tool execution service managing Meerkat policy and invocation tracking.
 * @returns Inline Pi extension registering the governed `codemode` tool and compaction hook.
 */
export function createSessionCodemodeExtension(execution: ToolExecutionService): InlineExtension {
  return {
    name: "meerkat-codemode",
    hidden: true,
    factory: async (pi) => {
      pi.on("session_compact", (_event, ctx) => {
        const keys = listCodemodeStoreKeys(ctx.sessionManager.getBranch());
        if (keys.length === 0) return;
        pi.appendEntry(CODEMODE_STORE_ENTRY_TYPE, { set: {}, delete: keys });
      });

      const nativeApi: ExtensionAPI = {
        ...pi,
        registerTool: ((definition: ToolDefinition) => {
          const governedDefinition =
            definition.name === CODEMODE_TOOL_NAME
              ? wrapCodemodeToolDefinition(definition)
              : definition;
          const wrapped = execution.registerTool(
            createRegisteredToolDefinition(governedDefinition, {
              permission: { kind: "read" },
            }),
          );
          pi.registerTool({
            ...governedDefinition,
            // Serialize root orchestrators with tool_search; calls inside a script may still run in parallel.
            executionMode: "sequential",
            execute: wrapped.execute,
          });
        }) as ExtensionAPI["registerTool"],
      };
      await createCodemodeExtension({ mode: "on", models: false })(nativeApi);
    },
  };
}

/**
 * Wraps Pi's native `codemode` tool definition to clarify `store()` bounds in tool declarations
 * and attach branch store usage diagnostics when a script fails due to store quota limits.
 */
function wrapCodemodeToolDefinition(definition: ToolDefinition): ToolDefinition {
  const originalPrepareLoadout = definition.prepareLoadout;
  const originalExecute = definition.execute;
  return {
    ...definition,
    description: augmentCodemodeDescription(definition.description),
    ...(originalPrepareLoadout
      ? {
          prepareLoadout: (loadout: ToolLoadout): ToolLoadoutChanges | undefined => {
            const changes = originalPrepareLoadout(loadout);
            const description = changes?.descriptions?.[definition.name];
            if (!changes || description === undefined) return changes;
            return {
              ...changes,
              descriptions: {
                ...changes.descriptions,
                [definition.name]: augmentCodemodeDescription(description),
              },
            };
          },
        }
      : {}),
    execute: async (toolCallId, params, signal, onUpdate, ctx) => {
      const result = await originalExecute(toolCallId, params, signal, onUpdate, ctx);
      return appendStoreLimitDiagnostics(result, ctx.sessionManager.getBranch());
    },
  };
}

/** Clarifies `store/load` limits and lifecycle rules in Pi's `codemode` tool description. */
function augmentCodemodeDescription(description: string): string {
  if (
    description.includes(COMPACT_STORE_INLINE_REPLACEMENT) ||
    description.includes(AUGMENTED_STORE_NOTE)
  ) {
    return description;
  }
  if (description.includes(DEFAULT_STORE_GLOBAL_PATTERNS[1])) {
    return description.replace(DEFAULT_STORE_GLOBAL_PATTERNS[1], COMPACT_STORE_INLINE_REPLACEMENT);
  }
  if (description.includes(DEFAULT_STORE_GLOBAL_PATTERNS[0])) {
    return description.replace(DEFAULT_STORE_GLOBAL_PATTERNS[0], `- ${AUGMENTED_STORE_NOTE}`);
  }
  return `${description}\n${AUGMENTED_STORE_NOTE}`;
}

/** Appends key-size diagnostics (without stored values) when a script hits `store()` limits. */
function appendStoreLimitDiagnostics<TDetails>(
  result: AgentToolResult<TDetails>,
  branch: readonly SessionEntry[],
): AgentToolResult<TDetails> {
  if (result.isError !== true || !hasStoreLimitError(result)) return result;
  const usage = readCodemodeStoreUsage(branch);
  const diagnostic = formatStoreUsageDiagnostic(usage);
  return {
    ...result,
    content: [...result.content, { type: "text", text: diagnostic }],
  };
}

function hasStoreLimitError(result: AgentToolResult<unknown>): boolean {
  for (let index = result.content.length - 1; index >= 0; index -= 1) {
    const item = result.content[index];
    if (item?.type !== "text") continue;
    const errorSection = extractScriptErrorSection(item.text);
    if (errorSection !== null && STORE_LIMIT_ERROR_PATTERN.test(errorSection)) {
      return true;
    }
  }
  return false;
}

function extractScriptErrorSection(text: string): string | null {
  if (text.startsWith("Script error:\n")) return text;
  const marker = "\nScript error:\n";
  const index = text.lastIndexOf(marker);
  return index >= 0 ? text.slice(index + 1) : null;
}

function isCodemodeStoreEntryData(data: unknown): data is CodemodeStoreEntryData {
  if (typeof data !== "object" || data === null) return false;
  const candidate = data as { set?: unknown; delete?: unknown };
  return (
    typeof candidate.set === "object" &&
    candidate.set !== null &&
    !Array.isArray(candidate.set) &&
    Array.isArray(candidate.delete) &&
    candidate.delete.every((key): key is string => typeof key === "string")
  );
}

/** Replays `codemode-store` custom entries along one branch to reconstruct live keys and values. */
function replayCodemodeStore(branch: readonly SessionEntry[]): Map<string, unknown> {
  const store = new Map<string, unknown>();
  for (const entry of branch) {
    if (
      entry.type !== "custom" ||
      entry.customType !== CODEMODE_STORE_ENTRY_TYPE ||
      !isCodemodeStoreEntryData(entry.data)
    ) {
      continue;
    }
    for (const key of entry.data.delete) store.delete(key);
    for (const [key, value] of Object.entries(entry.data.set)) store.set(key, value);
  }
  return store;
}

function listCodemodeStoreKeys(branch: readonly SessionEntry[]): string[] {
  return [...replayCodemodeStore(branch).keys()];
}

/** Computes store character usage matching `@earendil-works/pi-codemode`'s `key.length + json.length` accounting. */
function readCodemodeStoreUsage(branch: readonly SessionEntry[]): CodemodeStoreUsage {
  const store = replayCodemodeStore(branch);
  const keys: CodemodeStoreKeyUsage[] = [];
  let totalChars = 0;
  for (const [key, value] of store) {
    const valueChars = measureSerializedJsonChars(value);
    const keyTotalChars = key.length + valueChars;
    totalChars += keyTotalChars;
    keys.push({ key, totalChars: keyTotalChars, valueChars });
  }
  keys.sort(
    (left, right) => right.totalChars - left.totalChars || left.key.localeCompare(right.key),
  );
  return { totalChars, keys };
}

function measureSerializedJsonChars(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? 0 : json.length;
  } catch {
    return 0;
  }
}

function formatKeyPreview(key: string): string {
  const serialized = JSON.stringify(key);
  if (serialized.length <= MAX_DIAGNOSTIC_KEY_PREVIEW_CHARS) return serialized;
  return `${serialized.slice(0, MAX_DIAGNOSTIC_KEY_PREVIEW_CHARS - 3)}..."`;
}

function formatStoreUsageDiagnostic(usage: CodemodeStoreUsage): string {
  const limitsNote = `Limits: ${MAX_STORE_VALUE_CHARS} JSON chars per value, ${MAX_STORE_TOTAL_CHARS} total. Keep large data in script local variables or write it to a file with a tool; reserve store() for small IDs, cursors, or summaries.`;
  if (usage.keys.length === 0) {
    return [
      `Current codemode store usage on this session branch: 0 / ${MAX_STORE_TOTAL_CHARS} JSON chars (no persisted keys; the failed script itself exceeded a store limit).`,
      limitsNote,
    ].join("\n");
  }
  const shown = usage.keys.slice(0, MAX_DIAGNOSTIC_KEYS);
  const omittedCount = usage.keys.length - shown.length;
  const lines = [
    `Current codemode store usage on this session branch: ${usage.totalChars} / ${MAX_STORE_TOTAL_CHARS} JSON chars across ${usage.keys.length} key(s).`,
    "Largest persisted keys (delete stale keys with store(key, undefined)):",
    ...shown.map(
      (entry) =>
        `- ${formatKeyPreview(entry.key)}: ${entry.totalChars} chars (value ${entry.valueChars})`,
    ),
  ];
  if (omittedCount > 0) {
    lines.push(`- ... (${omittedCount} more key(s) omitted)`);
  }
  lines.push(limitsNote);
  return lines.join("\n");
}

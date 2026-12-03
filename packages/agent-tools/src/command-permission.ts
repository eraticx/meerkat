import { parse, quote, type Comment, type ControlOperator, type GlobPattern } from "shell-quote";

/** One shell command represented as argument tokens for prefix matching. */
export type CommandPrefix = readonly string[];

const supportedSeparators = new Set<ControlOperator["op"]>(["&&", "||", ";", "|"]);
const expansionMarker = { commandExpansion: true } as const;
type ExpansionMarker = typeof expansionMarker;

/** Number of leading tokens that identify a reusable command permission. */
const COMMAND_PREFIX_ARITY: Readonly<Record<string, number>> = {
  cat: 1,
  chmod: 1,
  chown: 1,
  cp: 1,
  file: 1,
  grep: 1,
  head: 1,
  ls: 1,
  mkdir: 1,
  mv: 1,
  pwd: 1,
  rm: 1,
  stat: 1,
  tail: 1,
  touch: 1,
  wc: 1,
  aws: 3,
  bun: 2,
  "bun run": 3,
  "bun x": 3,
  cargo: 2,
  "cargo add": 3,
  "cargo run": 3,
  cmake: 2,
  docker: 2,
  "docker builder": 3,
  "docker compose": 3,
  "docker container": 3,
  "docker image": 3,
  "docker network": 3,
  "docker volume": 3,
  gcloud: 3,
  gh: 3,
  git: 2,
  "git config": 3,
  "git remote": 3,
  "git stash": 3,
  go: 2,
  gradle: 2,
  kubectl: 2,
  "kubectl rollout": 3,
  make: 2,
  mvn: 2,
  npm: 2,
  "npm exec": 3,
  "npm init": 3,
  "npm run": 3,
  npx: 2,
  pnpm: 2,
  "pnpm dlx": 3,
  "pnpm exec": 3,
  "pnpm run": 3,
  python: 2,
  terraform: 2,
  "terraform workspace": 3,
  turbo: 2,
  yarn: 2,
  "yarn dlx": 3,
  "yarn run": 3,
};

/**
 * Parses shell source into independently authorized simple-command prefixes.
 *
 * @param command - Shell source requested by the model or entered in permission settings.
 * @returns Parsed token sequences, or null when the source contains unsupported shell semantics.
 */
export function parseCommandPrefixes(command: string): readonly CommandPrefix[] | null {
  return parseCommandSequence(command)?.commands ?? null;
}

/**
 * Extracts a single POSIX `cd <static path> && <simple command>` prefix for cwd normalization.
 *
 * @param source - Shell source before execution; expansions and additional commands are unsupported.
 * @returns The literal directory and safely quoted remaining command, or null for other forms.
 */
export function extractCommandDirectory(
  source: string,
): { directory: string; command: string } | null {
  if (process.platform === "win32") return null;
  const sequence = parseCommandSequence(source);
  if (!sequence || sequence.commands.length !== 2 || sequence.separators[0] !== "&&") return null;
  const [changeDirectory, nextCommand] = sequence.commands;
  if (!changeDirectory || changeDirectory[0] !== "cd" || !nextCommand) return null;
  const directoryIndex = changeDirectory[1] === "--" ? 2 : 1;
  const directory = changeDirectory[directoryIndex];
  if (
    changeDirectory.length !== directoryIndex + 1 ||
    !directory ||
    directory.startsWith("-") ||
    /[~$`{}!\r\n]/u.test(directory) ||
    !/^[A-Za-z0-9_./-]+$/u.test(nextCommand[0] ?? "") ||
    nextCommand[0] === "cd"
  ) {
    return null;
  }
  return { directory, command: formatCommandPrefix(nextCommand) };
}

/** Retains operators so cwd normalization cannot mistake a pipeline or fallback for `&&`. */
function parseCommandSequence(
  command: string,
): { commands: string[][]; separators: ControlOperator["op"][] } | null {
  const normalized = normalizeCommandNewlines(command.trim());
  if (!normalized) return null;

  let entries: ReturnType<typeof parse<ExpansionMarker>>;
  try {
    entries = parse<ExpansionMarker>(normalized, () => expansionMarker);
  } catch {
    return null;
  }

  const commands: string[][] = [[]];
  const separators: ControlOperator["op"][] = [];
  for (const entry of entries) {
    if (typeof entry === "string") {
      commands.at(-1)?.push(entry);
      continue;
    }
    if (isExpansionMarker(entry) || isComment(entry) || isGlobPattern(entry)) return null;
    if (!isControlOperator(entry) || !supportedSeparators.has(entry.op)) return null;
    if (commands.at(-1)?.length === 0) return null;
    separators.push(entry.op);
    commands.push([]);
  }

  return commands.every((tokens) => tokens.length > 0) ? { commands, separators } : null;
}

/**
 * Tests whether every parsed command begins with one persisted token prefix.
 *
 * @param commands - Simple commands extracted from one shell source.
 * @param allowedPrefixes - Globally allowed argument-token prefixes.
 * @returns True only when every command is covered by at least one rule.
 */
export function areCommandPrefixesAllowed(
  commands: readonly CommandPrefix[],
  allowedPrefixes: readonly CommandPrefix[],
): boolean {
  return (
    commands.length > 0 &&
    commands.every((command) =>
      allowedPrefixes.some(
        (prefix) =>
          prefix.length > 0 &&
          prefix.length <= command.length &&
          prefix.every((token, index) => token === command[index]),
      ),
    )
  );
}

/**
 * Derives a least-privilege permission suggestion using known command/subcommand arities.
 *
 * @param command - One safely parsed simple command.
 * @returns The known command prefix, or the complete command when its semantics are unknown.
 */
export function suggestCommandPermissionPrefix(command: CommandPrefix): CommandPrefix {
  if (command.some(isEnvironmentAssignment)) return command;
  if (command.length > 1 && command[1]?.startsWith("-")) return command;
  for (let length = command.length; length > 0; length -= 1) {
    const arity = COMMAND_PREFIX_ARITY[command.slice(0, length).join(" ")];
    if (arity !== undefined) return command.slice(0, arity);
  }
  return command;
}

/**
 * Produces an unambiguous shell representation for one parsed prefix.
 *
 * @param prefix - Argument tokens belonging to a single simple command.
 * @returns Shell-quoted text suitable for display and subsequent editing.
 */
export function formatCommandPrefix(prefix: CommandPrefix): string {
  return quote([...prefix]);
}

/**
 * Preserves quoted newlines while treating top-level newlines as command separators.
 *
 * @param command - Shell source to normalize without expanding variables.
 * @returns Normalized source, or null for incomplete quotes and escaped newlines.
 */
export function normalizeCommandNewlines(command: string): string | null {
  if (!command) return null;
  let quoteCharacter: "'" | '"' | null = null;
  let escaped = false;
  let normalized = "";

  for (const character of command) {
    if (escaped) {
      if (character === "\n") return null;
      normalized += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quoteCharacter !== "'") {
      normalized += character;
      escaped = true;
      continue;
    }
    if (character === "`" && quoteCharacter !== "'") return null;
    if (character === quoteCharacter) {
      quoteCharacter = null;
      normalized += character;
      continue;
    }
    if (!quoteCharacter && (character === "'" || character === '"')) {
      quoteCharacter = character;
      normalized += character;
      continue;
    }
    normalized += character === "\n" && !quoteCharacter ? " ; " : character;
  }

  return escaped || quoteCharacter ? null : normalized;
}

function isEnvironmentAssignment(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
}

function isControlOperator(value: object): value is ControlOperator {
  return "op" in value && typeof value.op === "string" && value.op !== "glob";
}

function isGlobPattern(value: object): value is GlobPattern {
  return "op" in value && value.op === "glob" && "pattern" in value;
}

function isComment(value: object): value is Comment {
  return "comment" in value;
}

function isExpansionMarker(value: object): value is ExpansionMarker {
  return "commandExpansion" in value && value.commandExpansion === true;
}

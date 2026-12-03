import { randomUUID } from "node:crypto";

import {
  areCommandPrefixesAllowed,
  formatCommandPrefix,
  parseCommandPrefixes,
  type CommandPrefix,
} from "@meerkat/agent-tools";
import type { CommandPermissionRule } from "@meerkat/protocol";

import type { MeerkatConfigStore } from "../storage/config-store.js";

export class CommandPermissionRuleNotFoundError extends Error {}
export class DuplicateCommandPermissionRuleError extends Error {}
export class InvalidCommandPermissionRuleError extends Error {}

/** Reads validated in-memory permission rules and serializes edits through meerkat.json. */
export class CommandPermissionService {
  public constructor(private readonly config: MeerkatConfigStore) {}

  /** @returns Rules in creation order, with display commands derived from validated tokens. */
  public listRules(): CommandPermissionRule[] {
    return this.config.get().commandPermissionRules.map((rule) => ({
      ...rule,
      command: formatCommandPrefix(rule.tokens),
    }));
  }

  /** @returns Whether every parsed command is covered; performs no database or file reads. */
  public allows(commands: readonly CommandPrefix[]): boolean {
    return areCommandPrefixesAllowed(
      commands,
      this.config.get().commandPermissionRules.map(({ tokens }) => tokens),
    );
  }

  /** Adds one safe simple-command prefix; rejects duplicates within the config mutation lock. */
  public async createRule(command: string): Promise<CommandPermissionRule> {
    const tokens = parseRule(command);
    const now = new Date().toISOString();
    const rule = { id: randomUUID().replaceAll("-", ""), tokens, createdAt: now, updatedAt: now };
    await this.config.update((current) => {
      requireUnique(current.commandPermissionRules, tokens);
      return { ...current, commandPermissionRules: [...current.commandPermissionRules, rule] };
    });
    return { ...rule, command: formatCommandPrefix(tokens) };
  }

  /** Replaces a rule by ID; fails if removed concurrently or equivalent to another rule. */
  public async updateRule(ruleId: string, command: string): Promise<CommandPermissionRule> {
    const tokens = parseRule(command);
    const saved = await this.config.update((current) => {
      if (!current.commandPermissionRules.some(({ id }) => id === ruleId))
        throw new CommandPermissionRuleNotFoundError();
      requireUnique(current.commandPermissionRules, tokens, ruleId);
      return {
        ...current,
        commandPermissionRules: current.commandPermissionRules.map((rule) =>
          rule.id === ruleId ? { ...rule, tokens, updatedAt: new Date().toISOString() } : rule,
        ),
      };
    });
    const rule = saved.commandPermissionRules.find(({ id }) => id === ruleId);
    if (!rule) throw new CommandPermissionRuleNotFoundError();
    return {
      ...rule,
      command: formatCommandPrefix(tokens),
    };
  }

  /** Deletes one rule from durable configuration; missing IDs fail explicitly. */
  public async deleteRule(ruleId: string): Promise<void> {
    await this.config.update((current) => {
      if (!current.commandPermissionRules.some(({ id }) => id === ruleId))
        throw new CommandPermissionRuleNotFoundError();
      return {
        ...current,
        commandPermissionRules: current.commandPermissionRules.filter(({ id }) => id !== ruleId),
      };
    });
  }
}

function parseRule(command: string): string[] {
  const prefixes = parseCommandPrefixes(command);
  if (!prefixes || prefixes.length !== 1 || !prefixes[0])
    throw new InvalidCommandPermissionRuleError();
  return [...prefixes[0]];
}

function requireUnique(
  rules: readonly { id: string; tokens: readonly string[] }[],
  tokens: readonly string[],
  excludedId?: string,
): void {
  if (
    rules.some(
      (rule) => rule.id !== excludedId && JSON.stringify(rule.tokens) === JSON.stringify(tokens),
    )
  )
    throw new DuplicateCommandPermissionRuleError();
}

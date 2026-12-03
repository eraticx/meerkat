import {
  getToolRegistrationMetadata,
  type AgentRequestIntent,
  type AgentToolSet,
} from "@meerkat/tool-execution";

/**
 * Selects task-relevant tools while preserving each tool as an observable invocation.
 *
 * Soft analysis requests remain general and keep mutation tools. Only explicit read-only
 * constraints remove edit/command tools so later implementation steps are not cut off early.
 *
 * @param availableTools - Tools already filtered by the configured Agent capability policy.
 * @param intent - Conservative intent inferred from the current user request.
 * @returns A copied tool set; explicit read-only requests exclude mutation and command tools.
 */
export function selectAgentTools(
  availableTools: AgentToolSet,
  intent: AgentRequestIntent,
): AgentToolSet {
  return Object.fromEntries(
    Object.entries(availableTools).filter(([, tool]) => {
      if (intent !== "read-only") return true;
      return getToolRegistrationMetadata(tool)?.permission?.kind === "read";
    }),
  );
}

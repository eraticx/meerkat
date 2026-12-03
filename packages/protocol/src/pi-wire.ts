export { piThinkingLevelSchema } from "./pi-wire-common.js";

export {
  piAgentMessageSchema,
  piAssistantMessageSchema,
  piImageContentSchema,
  piJsonValueSchema,
  piToolCallContentSchema,
  piToolResultMessageSchema,
  piTextContentSchema,
  piUsageSchema,
  type PiAgentMessage,
  type PiAssistantMessage,
  type PiToolResultMessage,
  type PiUsage,
} from "./pi-wire-messages.js";

export {
  piSessionEntrySchema,
  piSessionHeaderSchema,
  piSessionTreeNodeSchema,
  type PiSessionEntry,
  type PiSessionHeader,
  type PiSessionTreeNode,
} from "./pi-wire-sessions.js";

export { piAgentSessionEventSchema, type PiAgentSessionEvent } from "./pi-wire-events.js";

export {
  piExtensionErrorSchema,
  piExtensionUiRequestSchema,
  piExtensionUiResponseSchema,
  type PiExtensionError,
  type PiExtensionUiRequest,
  type PiExtensionUiResponse,
} from "./pi-wire-ui.js";

import { piAgentSessionEventSchema } from "./pi-wire-events.js";
import { piExtensionErrorSchema, piExtensionUiRequestSchema } from "./pi-wire-ui.js";

export const piSessionStreamEventSchema = piAgentSessionEventSchema
  .or(piExtensionUiRequestSchema)
  .or(piExtensionErrorSchema);

export type PiSessionStreamEvent = PiAgentSessionEvent | PiExtensionUiRequest | PiExtensionError;
import type { PiAgentSessionEvent } from "./pi-wire-events.js";
import type { PiExtensionError, PiExtensionUiRequest } from "./pi-wire-ui.js";

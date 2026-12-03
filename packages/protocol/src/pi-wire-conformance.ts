import type { z } from "zod";

import type {
  AgentSession,
  JsonAgentSessionEvent,
  RpcExtensionUIRequest,
  RpcExtensionUIResponse,
  SessionEntry,
  SessionHeader,
  SessionTreeNode,
} from "@earendil-works/pi-coding-agent";

import type { piAgentSessionEventSchema } from "./pi-wire-events.js";
import type { piThinkingLevelSchema } from "./pi-wire-common.js";
import type { piAgentMessageSchema } from "./pi-wire-messages.js";
import type {
  piSessionEntrySchema,
  piSessionHeaderSchema,
  piSessionTreeNodeSchema,
} from "./pi-wire-sessions.js";
import type { piExtensionUiRequestSchema, piExtensionUiResponseSchema } from "./pi-wire-ui.js";

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
    ? (<Value>() => Value extends Right ? 1 : 2) extends <Value>() => Value extends Left ? 1 : 2
      ? true
      : false
    : false;
type Assert<Condition extends true> = Condition;
type OptionalKeys<Value extends object> = {
  [Key in keyof Value]-?: object extends Pick<Value, Key> ? Key : never;
}[keyof Value];
type NormalizeOptional<Value extends object> = {
  [Key in Exclude<keyof Value, OptionalKeys<Value>>]: Value[Key];
} & {
  [Key in OptionalKeys<Value>]?: Exclude<Value[Key], undefined>;
};
type Compatible<Left extends object, Right extends object> =
  NormalizeOptional<Left> extends NormalizeOptional<Right>
    ? NormalizeOptional<Right> extends NormalizeOptional<Left>
      ? true
      : false
    : false;
type VariantKeyMap<Union, Discriminant extends PropertyKey> =
  Union extends Record<Discriminant, infer Value extends PropertyKey>
    ? { [Key in Value]: keyof Union }
    : never;

type WireAgentMessage = z.infer<typeof piAgentMessageSchema>;
type PiAgentMessage = Extract<SessionEntry, { type: "message" }>["message"];
type WireAssistantContent = Extract<WireAgentMessage, { role: "assistant" }>["content"][number];
type PiAssistantContent = Extract<PiAgentMessage, { role: "assistant" }>["content"][number];
type WireEvent = z.infer<typeof piAgentSessionEventSchema>;
type WireAssistantDelta = Extract<WireEvent, { type: "message_update" }>["assistantMessageEvent"];
type PiAssistantDelta = Extract<
  JsonAgentSessionEvent,
  { type: "message_update" }
>["assistantMessageEvent"];

/**
 * Compile-time upgrade gate for Pi's closed wire unions and their field sets.
 * Values typed by Pi as `unknown` or `any` stay runtime-validated as JSON-safe by their schemas.
 */
export type PiWireConformance = [
  Assert<Equal<z.infer<typeof piThinkingLevelSchema>, AgentSession["thinkingLevel"]>>,
  Assert<Compatible<z.infer<typeof piSessionHeaderSchema>, SessionHeader>>,
  Assert<Equal<VariantKeyMap<WireAgentMessage, "role">, VariantKeyMap<PiAgentMessage, "role">>>,
  Assert<
    Equal<VariantKeyMap<WireAssistantContent, "type">, VariantKeyMap<PiAssistantContent, "type">>
  >,
  Assert<
    Equal<
      VariantKeyMap<z.infer<typeof piSessionEntrySchema>, "type">,
      VariantKeyMap<SessionEntry, "type">
    >
  >,
  Assert<Equal<keyof z.infer<typeof piSessionTreeNodeSchema>, keyof SessionTreeNode>>,
  Assert<Equal<VariantKeyMap<WireEvent, "type">, VariantKeyMap<JsonAgentSessionEvent, "type">>>,
  Assert<Equal<VariantKeyMap<WireAssistantDelta, "type">, VariantKeyMap<PiAssistantDelta, "type">>>,
  Assert<
    Equal<
      VariantKeyMap<z.infer<typeof piExtensionUiRequestSchema>, "method">,
      VariantKeyMap<RpcExtensionUIRequest, "method">
    >
  >,
  Assert<Compatible<z.infer<typeof piExtensionUiResponseSchema>, RpcExtensionUIResponse>>,
];

import { z } from "zod";

export const piExtensionUiRequestSchema = z.discriminatedUnion("method", [
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("select"),
      title: z.string(),
      options: z.array(z.string()),
      timeout: z.number().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("confirm"),
      title: z.string(),
      message: z.string(),
      timeout: z.number().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("input"),
      title: z.string(),
      placeholder: z.string().optional(),
      timeout: z.number().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("editor"),
      title: z.string(),
      prefill: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("notify"),
      message: z.string(),
      notifyType: z.enum(["info", "warning", "error"]).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("setStatus"),
      statusKey: z.string(),
      statusText: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("setWidget"),
      widgetKey: z.string(),
      widgetLines: z.array(z.string()).optional(),
      widgetPlacement: z.enum(["aboveEditor", "belowEditor"]).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("setTitle"),
      title: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_request"),
      id: z.string(),
      method: z.literal("set_editor_text"),
      text: z.string(),
    })
    .strict(),
]);

export const piExtensionUiResponseSchema = z.union([
  z
    .object({ type: z.literal("extension_ui_response"), id: z.string(), value: z.string() })
    .strict(),
  z
    .object({ type: z.literal("extension_ui_response"), id: z.string(), confirmed: z.boolean() })
    .strict(),
  z
    .object({
      type: z.literal("extension_ui_response"),
      id: z.string(),
      cancelled: z.literal(true),
    })
    .strict(),
]);

export const piExtensionErrorSchema = z
  .object({
    type: z.literal("extension_error"),
    extensionPath: z.string(),
    event: z.string(),
    error: z.string(),
  })
  .strict();

export type PiExtensionUiRequest = z.infer<typeof piExtensionUiRequestSchema>;
export type PiExtensionUiResponse = z.infer<typeof piExtensionUiResponseSchema>;
export type PiExtensionError = z.infer<typeof piExtensionErrorSchema>;

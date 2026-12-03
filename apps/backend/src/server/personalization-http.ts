import type { IncomingMessage } from "node:http";

import {
  personalizationSettingsSchema,
  updatePersonalizationSettingsRequestSchema,
} from "@meerkat/protocol";

import { ApiServiceError } from "./errors.js";
import {
  PersonalizationContentTooLargeError,
  PersonalizationFileError,
  type PersonalizationService,
} from "../personalization/service.js";
import { readJsonBody } from "./read-json-body.js";

interface PersonalizationHttpResult {
  readonly status: 200;
  readonly body: unknown;
}

/**
 * Handles the active environment's global AGENTS.md resource.
 *
 * @param service - Environment-wide personalization file coordinator.
 * @param request - Incoming loopback request.
 * @param url - Parsed request URL.
 * @returns A validated JSON response, or null when the route belongs elsewhere.
 */
export async function handlePersonalizationRequest(
  service: PersonalizationService,
  request: IncomingMessage,
  url: URL,
): Promise<PersonalizationHttpResult | null> {
  if (url.pathname !== "/api/personalization") return null;

  try {
    if (request.method === "GET") {
      return {
        status: 200,
        body: personalizationSettingsSchema.parse({ content: await service.getSettings() }),
      };
    }
    if (request.method === "PUT") {
      const parsed = updatePersonalizationSettingsRequestSchema.safeParse(
        await readJsonBody(request),
      );
      if (!parsed.success) throwInvalidSettings();
      return {
        status: 200,
        body: personalizationSettingsSchema.parse({
          content: await service.updateSettings(parsed.data.content),
        }),
      };
    }
    return null;
  } catch (error) {
    if (error instanceof PersonalizationContentTooLargeError) {
      throw new ApiServiceError("INVALID_REQUEST", "自定义系统提示词不能超过 32 KiB。");
    }
    if (error instanceof PersonalizationFileError) {
      throw new ApiServiceError("INTERNAL_ERROR", error.message);
    }
    throw error;
  }
}

function throwInvalidSettings(): never {
  throw new ApiServiceError("INVALID_REQUEST", "个性化设置格式无效。");
}

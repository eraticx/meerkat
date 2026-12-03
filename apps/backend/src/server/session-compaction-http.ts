import type { IncomingMessage } from "node:http";

import {
  sessionCompactionSettingsSchema,
  updateSessionCompactionSettingsRequestSchema,
} from "@meerkat/protocol";

import type { SessionCompactionSettingsService } from "../session/compaction-settings.js";
import { ApiServiceError } from "./errors.js";
import { readJsonBody } from "./read-json-body.js";

interface SessionCompactionSettingsHttpResult {
  readonly status: 200;
  readonly body: unknown;
}

/**
 * Handles the global automatic-compaction preference used by all Sessions.
 * @param service - Environment-wide settings coordinator backed by the shared config store.
 * @param request - Authenticated loopback request; PUT replaces the complete preference.
 * @param url - Parsed request URL used to match the settings resource.
 * @returns Validated saved settings, or null for unrelated routes and methods.
 * @throws {ApiServiceError} For invalid input; persistence failures propagate to HTTP error mapping.
 */
export async function handleSessionCompactionSettingsRequest(
  service: SessionCompactionSettingsService,
  request: IncomingMessage,
  url: URL,
): Promise<SessionCompactionSettingsHttpResult | null> {
  if (url.pathname !== "/api/session-compaction-settings") return null;

  if (request.method === "GET") {
    return {
      status: 200,
      body: sessionCompactionSettingsSchema.parse(service.getSettings()),
    };
  }
  if (request.method === "PUT") {
    const parsed = updateSessionCompactionSettingsRequestSchema.safeParse(
      await readJsonBody(request),
    );
    if (!parsed.success) {
      throw new ApiServiceError("INVALID_REQUEST", "长会话压缩设置格式无效。");
    }
    return {
      status: 200,
      body: sessionCompactionSettingsSchema.parse(await service.updateSettings(parsed.data)),
    };
  }
  return null;
}

import type { IncomingMessage } from "node:http";

import { ApiServiceError } from "./errors.js";

const MAX_REQUEST_BYTES = 512 * 1024;

/**
 * Reads one bounded application/json request body.
 *
 * @param request - Incoming loopback HTTP request.
 * @returns The parsed untrusted JSON value for schema validation.
 * @throws {ApiServiceError} When the media type, size or JSON syntax is invalid.
 */
export async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
    throw new ApiServiceError("INVALID_REQUEST", "请求必须使用 application/json。");
  }

  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    byteLength += buffer.byteLength;
    if (byteLength > MAX_REQUEST_BYTES) {
      throw new ApiServiceError("INVALID_REQUEST", "请求内容过大。");
    }
    chunks.push(buffer);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new ApiServiceError("INVALID_REQUEST", "请求不是有效的 JSON。");
  }
}

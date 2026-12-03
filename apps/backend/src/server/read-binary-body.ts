import type { IncomingMessage } from "node:http";

import { ApiServiceError } from "./errors.js";

/**
 * Reads one bounded binary request body.
 *
 * @param request - Incoming loopback HTTP request.
 * @param maxBytes - Maximum accepted byte length.
 * @returns Non-empty request bytes.
 * @throws {ApiServiceError} When the body is empty or exceeds the limit.
 */
export async function readBinaryBody(request: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const tooLarge = `文件不能超过 ${Math.floor(maxBytes / (1024 * 1024))} MB。`;
  const declaredLength = Number(request.headers["content-length"] ?? 0);
  if (declaredLength > maxBytes) {
    throw new ApiServiceError("INVALID_REQUEST", tooLarge);
  }

  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    byteLength += buffer.byteLength;
    if (byteLength > maxBytes) {
      throw new ApiServiceError("INVALID_REQUEST", tooLarge);
    }
    chunks.push(buffer);
  }
  if (byteLength === 0) {
    throw new ApiServiceError("INVALID_REQUEST", "文件内容不能为空。");
  }
  return Buffer.concat(chunks);
}

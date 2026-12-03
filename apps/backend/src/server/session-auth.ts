import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

import type { MeerkatEnvironment } from "../environment.js";

export const SESSION_TOKEN_QUERY_PARAMETER = "access_token";
const MINIMUM_SESSION_TOKEN_LENGTH = 32;

/**
 * Resolves the optional development token or required production session token.
 *
 * @param environment - Active Backend data and network environment.
 * @param value - Raw `MEERKAT_SESSION_TOKEN` supplied by the desktop shell.
 * @returns The token to enforce, or null for an unauthenticated development Backend.
 * @throws When production starts without a sufficiently strong token.
 */
export function resolveBackendSessionToken(
  environment: MeerkatEnvironment,
  value: string | undefined,
): string | null {
  const token = value?.trim() || null;
  if (environment === "development" && token === null) {
    return null;
  }
  if (token === null || token.length < MINIMUM_SESSION_TOKEN_LENGTH) {
    throw new Error("MEERKAT_SESSION_TOKEN must contain at least 32 characters in production.");
  }
  return token;
}

/**
 * Verifies the desktop session token without exposing comparison timing.
 *
 * Query authentication supports local image and video URLs used by native browser elements.
 *
 * @param request - Incoming loopback request.
 * @param url - Parsed request URL used for the media-token fallback.
 * @param expectedToken - Configured session token, or null in ordinary development mode.
 * @returns Whether the request belongs to the active desktop session.
 */
export function isAuthorizedBackendRequest(
  request: IncomingMessage,
  url: URL,
  expectedToken: string | null,
): boolean {
  if (expectedToken === null) {
    return true;
  }

  const authorization = request.headers.authorization;
  const bearerToken = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : null;
  const suppliedToken = bearerToken ?? url.searchParams.get(SESSION_TOKEN_QUERY_PARAMETER);
  return suppliedToken !== null && tokensMatch(suppliedToken, expectedToken);
}

function tokensMatch(suppliedToken: string, expectedToken: string): boolean {
  const supplied = Buffer.from(suppliedToken);
  const expected = Buffer.from(expectedToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

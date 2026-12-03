import { z } from "zod";

/** Compact UUID encoded as 32 lowercase hexadecimal characters without separators. */
export const compactUuidSchema = z
  .string()
  .regex(/^[0-9a-f]{32}$/, "Must be a compact lowercase UUID");

/** Short locally generated identifier encoded as 16 lowercase hexadecimal characters. */
export const shortHexIdSchema = z
  .string()
  .regex(/^[0-9a-f]{16}$/, "Must be a 16-character lowercase hexadecimal ID");

/**
 * Converts a canonical UUID string to the compact lowercase representation.
 *
 * @param value - UUID text, with or without hyphens.
 * @returns The lowercase UUID text without hyphens.
 */
export function toCompactUuid(value: string): string {
  return value.replaceAll("-", "").toLowerCase();
}

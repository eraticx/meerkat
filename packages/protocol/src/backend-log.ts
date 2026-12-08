import { z } from "zod";

/** A private sidecar stderr frame; ordinary stderr is not a runtime log fallback. */
export const BACKEND_LOG_FALLBACK_PREFIX = "MEERKAT_BACKEND_LOG_FALLBACK ";
/** A bounded diagnostic emitted by the managed Backend before READY. */
export const BACKEND_STARTUP_DIAGNOSTIC_PREFIX = "MEERKAT_BACKEND_STARTUP_DIAGNOSTIC ";
export const BACKEND_LOG_STATUS_EVENT = "meerkat://backend-log-status";
export const MAX_BACKEND_LOG_DIAGNOSTIC_BYTES = 768;

const statusFields = {
  state: z.enum(["degraded", "recovered"]),
  unwritten: z.number().int().nonnegative(),
  unconfirmed: z.number().int().nonnegative(),
  reason: z.enum(["open", "rotate", "append", "queue_full", "shutdown_timeout"]).optional(),
  code: z
    .string()
    .regex(/^[A-Z0-9_]{1,48}$/u)
    .optional(),
};

/** The Backend sends only preselected log text and sink health, not child-process output. */
export interface BackendLogFallbackNotice {
  readonly state: "degraded" | "recovered";
  /** Cumulative count of records without a confirmed complete append. */
  readonly unwritten: number;
  /** Subset of unwritten records whose append was attempted. */
  readonly unconfirmed: number;
  readonly reason?: z.infer<typeof statusFields.reason>;
  readonly code?: string;
  readonly line?: string | undefined;
}

/** Desktop snapshots retain only a few recent fallback records for the current sidecar. */
export const backendLogStatusSchema = z
  .object({
    ...statusFields,
    records: z.array(z.string().max(MAX_BACKEND_LOG_DIAGNOSTIC_BYTES)).max(4),
  })
  .strict()
  .refine(({ unwritten, unconfirmed }) => unconfirmed <= unwritten);
export type BackendLogStatus = z.infer<typeof backendLogStatusSchema>;

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  compactUuidSchema,
  runtimeCursorSchema,
  runtimeRecordIdSchema,
  sessionPlanSchema,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";

const schema = z
  .object({
    sessionId: z.string().min(1),
    atRecordId: runtimeCursorSchema,
    leafId: z.string().nullable(),
    documentAfter: runtimeCursorSchema.nullable(),
    executionAnchor: z.string().nullable(),
    executionQuery: z
      .object({ planId: compactUuidSchema, revision: sessionPlanSchema.shape.revision })
      .strict()
      .optional(),
    pendingDocument: z
      .object({
        recordId: runtimeRecordIdSchema,
        planId: compactUuidSchema,
        phase: z.enum(["ASC", "DESC"]),
        after: runtimeRecordIdSchema.nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type PlanPageCursor = z.infer<typeof schema>;
const keys = new WeakMap<object, Buffer>();
const prefix = "plans-v1.";

/** Signed immutable query positions share a connection key; restarting the Backend requires a new product snapshot. */
export class PlanPageCursors {
  private readonly key: Buffer;

  public constructor(connection: object) {
    this.key = keys.get(connection) ?? randomBytes(32);
    keys.set(connection, this.key);
  }

  /** Encodes only verified positions, without retaining a Session-sized cursor cache. */
  public encode(cursor: PlanPageCursor): string {
    const body = Buffer.from(JSON.stringify(schema.parse(cursor))).toString("base64url");
    return `${prefix}${body}.${this.sign(body).toString("base64url")}`;
  }

  /** A token cannot change Session, watermark or the previously proven next ancestor. */
  public decode(sessionId: string, cursor: string): PlanPageCursor {
    if (cursor.length > 2048 || !cursor.startsWith(prefix)) return invalidCursor();
    const [body, signature, extra] = cursor.slice(prefix.length).split(".");
    if (
      !body ||
      !signature ||
      extra !== undefined ||
      !/^[A-Za-z0-9_-]+$/.test(body) ||
      !/^[A-Za-z0-9_-]{43}$/.test(signature)
    )
      return invalidCursor();
    const bytes = Buffer.from(signature, "base64url");
    if (bytes.length !== 32 || !timingSafeEqual(this.sign(body), bytes)) return invalidCursor();
    try {
      const parsed = schema.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
      if (parsed.sessionId !== sessionId) return invalidCursor();
      return parsed;
    } catch {
      return invalidCursor();
    }
  }

  private sign(body: string): Buffer {
    return createHmac("sha256", this.key).update(body).digest();
  }
}

function invalidCursor(): never {
  throw new ApiServiceError("SESSION_ENTRY_CURSOR_INVALID", "计划游标失效，请重新同步会话。");
}

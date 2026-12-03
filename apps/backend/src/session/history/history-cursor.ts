import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { leadingContinuationSchema } from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";

const continuationSpanSchema = z
  .object({
    firstRecordId: z.string().regex(/^[1-9]\d*$/),
    previousId: z.string().min(1).nullable(),
    group: leadingContinuationSchema.nullable(),
  })
  .strict();
const cursorSchema = z
  .object({
    version: z.literal(1),
    sessionId: z.string().min(1),
    leafId: z.string().min(1),
    beforeId: z.string().min(1),
    anchorId: z.string().min(1),
    continuation: continuationSpanSchema,
  })
  .strict();

/** A verified contiguous ancestor span with the same display group; it grants no execution permission. */
export type HistoryContinuationSpan = z.infer<typeof continuationSpanSchema>;
export type HistoryCursor = z.infer<typeof cursorSchema>;
const PREFIX = "history-v1.";
const cursorKeys = new WeakMap<object, Buffer>();

/**
 * Signs immutable branch anchors so following a page does not prove membership from the leaf again.
 * Repositories sharing one database connection share the key; Backend restart requires a fresh snapshot.
 */
export class HistoryCursors {
  private readonly key: Buffer;

  public constructor(connection: object) {
    this.key = cursorKeys.get(connection) ?? randomBytes(32);
    cursorKeys.set(connection, this.key);
  }

  /** Encodes verified immutable anchors and their bounded display proof, without storing a server-side cursor cache. */
  public encode(cursor: HistoryCursor): string {
    const body = Buffer.from(JSON.stringify(cursorSchema.parse(cursor))).toString("base64url");
    return `${PREFIX}${body}.${this.sign(body).toString("base64url")}`;
  }

  /** 验证当前签名游标及 Session 归属；无效或非签名游标直接拒绝。 */
  public decode(sessionId: string, cursor: string): HistoryCursor {
    if (!cursor.length || cursor.length > 8192) invalidHistoryCursor();
    if (!cursor.startsWith(PREFIX)) invalidHistoryCursor();
    const parts = cursor.slice(PREFIX.length).split(".");
    const body = parts[0];
    const signature = parts[1];
    if (
      parts.length !== 2 ||
      !body ||
      !signature ||
      !/^[A-Za-z0-9_-]+$/.test(body) ||
      !/^[A-Za-z0-9_-]{43}$/.test(signature) ||
      !timingSafeEqual(this.sign(body), Buffer.from(signature, "base64url"))
    )
      invalidHistoryCursor();
    try {
      const parsed = cursorSchema.parse(
        JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as unknown,
      );
      if (parsed.sessionId !== sessionId) invalidHistoryCursor();
      return parsed;
    } catch {
      return invalidHistoryCursor();
    }
  }

  private sign(body: string): Buffer {
    return createHmac("sha256", this.key).update(body).digest();
  }
}

export function invalidHistoryCursor(): never {
  throw new ApiServiceError(
    "SESSION_ENTRY_CURSOR_INVALID",
    "历史游标无效或不属于固定分支，请重新同步。",
  );
}

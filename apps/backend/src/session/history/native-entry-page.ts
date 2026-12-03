import {
  RUNTIME_PAGE_BYTE_LIMIT,
  SESSION_ENTRY_INLINE_BYTE_LIMIT,
  piSessionEntrySchema,
  sessionEntryReferenceSchema,
  type PiSessionEntry,
  type SessionEntryReference,
} from "@meerkat/protocol";
import { piEntryTypeSql } from "../../storage/run-event-type.js";
import {
  inconsistent,
  rowInteger,
  rowNullableText,
  rowText,
  type RuntimeRow,
} from "../runtime/runtime-sql.js";

/** Only small bodies cross SQLite/JS; pi_type restores native categories for history algorithms. */
export function nativeEntryPageColumns(alias: "" | "body" = ""): string {
  const prefix = alias ? `${alias}.` : "";
  const json = `${prefix}data_json`;
  return `${prefix}id AS record_id, ${prefix}entry_id,
    ${prefix}parent_entry_id AS parent_id, ${piEntryTypeSql(alias)} AS pi_type,
    json_extract(${json}, '$.customType') AS custom_type, length(CAST(${json} AS BLOB)) AS byte_length,
    CASE WHEN length(CAST(${json} AS BLOB)) <= ${SESSION_ENTRY_INLINE_BYTE_LIMIT}
      THEN ${json} ELSE NULL END AS data_json`;
}

/** Builds a selected page without expanding its inline byte budget or losing a large body's position. */
export class NativeEntryPage {
  private readonly rows: RuntimeRow[] = [];
  private readonly references: SessionEntryReference[] = [];
  private readonly order: string[] = [];
  private readonly seen = new Set<string>();

  public constructor(private readonly sessionId: string) {}

  /** Accepts one previously scope/cursor-selected native row; parsing never touches an oversized JSON body. */
  public append(row: RuntimeRow): void {
    if (this.order.length >= 256) throw inconsistent("原生正文页超出条数上限。");
    const id = rowText(row, "entry_id");
    if (this.seen.has(id)) throw inconsistent("原生正文页包含重复身份。");
    const parentId = rowNullableText(row, "parent_id");
    const length = Number(rowInteger(row, "byte_length"));
    if (!Number.isSafeInteger(length) || length <= 0) throw inconsistent("原生正文字节长度无效。");
    this.references.push(
      sessionEntryReferenceSchema.parse({
        sessionId: this.sessionId,
        id,
        parentId,
        recordId: rowInteger(row, "record_id").toString(),
        byteLength: length,
      }),
    );
    this.rows.push(row);
    this.order.push(id);
    this.seen.add(id);
  }

  /** The sideband is omitted for fully inline pages, preserving the existing native Entry response shape. */
  public result() {
    const entries: PiSessionEntry[] = [];
    const references: SessionEntryReference[] = [];
    // Reserve every reference/order identity first; later inline choices cannot crowd out the page's final rows.
    let bytes =
      Buffer.byteLength(
        JSON.stringify({ entries, entryReferences: this.references, entryOrder: this.order }),
      ) +
      this.order.length * 64;
    if (bytes > RUNTIME_PAGE_BYTE_LIMIT) throw inconsistent("原生正文页引用超出字节预算。");
    for (const [index, row] of this.rows.entries()) {
      const reference = this.references[index];
      if (!reference) throw inconsistent("原生正文页引用缺失。");
      const json = rowNullableText(row, "data_json");
      if (json !== null) {
        const entry = piSessionEntrySchema.parse(JSON.parse(json) as unknown);
        if (entry.id !== reference.id || entry.parentId !== reference.parentId)
          throw inconsistent("原生正文页身份不匹配。");
        const addedBytes =
          Buffer.byteLength(JSON.stringify(entry)) - Buffer.byteLength(JSON.stringify(reference));
        if (bytes + addedBytes <= RUNTIME_PAGE_BYTE_LIMIT) {
          entries.push(entry);
          bytes += addedBytes;
        } else references.push(reference);
      } else references.push(reference);
    }
    return {
      entries,
      ...(references.length ? { entryReferences: references, entryOrder: this.order } : {}),
    };
  }
}

/** Product projections receive all selected identities even when a large native body was returned by reference. */
export function nativePageIdentities(page: {
  entries: readonly { id: string }[];
  entryOrder?: readonly string[] | undefined;
}): readonly { id: string }[] {
  return page.entryOrder?.map((id) => ({ id })) ?? page.entries;
}

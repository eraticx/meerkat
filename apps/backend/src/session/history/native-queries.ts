import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { piSessionEntrySchema } from "@meerkat/protocol";
import { piEntryTypeSql } from "../../storage/run-event-type.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import {
  inconsistent,
  rowInteger,
  rowNullableText,
  rowText,
  type RuntimeRow,
} from "../runtime/runtime-sql.js";

/** Structural branch identity; reading a link never returns its message content. */
export interface NativeEntryLink {
  id: string;
  parentId: string | null;
  recordId: string;
  /** Pi 原生类别，由数据库分类还原；计划仍为 custom/custom_message。 */
  type: string;
  role: string | null;
  customType: string | null;
}

/** One verified branch identity set, retaining metadata locators only for explicitly requested custom subtypes. */
export interface NativeBranchScope {
  readonly sessionId: string;
  readonly leafId: string | null;
  readonly entryIds: ReadonlySet<string>;
  /** Leaf-to-root order; these are identities, never native/custom message bodies. */
  readonly customEntries: readonly NativeEntryLink[];
}

const linkColumns = `id AS record_id, run_event.entry_id AS entry_id,
  run_event.parent_entry_id AS parent_id, ${piEntryTypeSql("run_event")} AS pi_type,
  json_extract(data_json, '$.message.role') AS role, json_extract(data_json, '$.customType') AS custom_type`;
const ancestorPath = `WITH RECURSIVE path AS (
  SELECT ${linkColumns} FROM run_event
  WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?
  UNION ALL
  SELECT body.id, body.entry_id, body.parent_entry_id,
    ${piEntryTypeSql("body")}, json_extract(body.data_json, '$.message.role'), json_extract(body.data_json, '$.customType')
  FROM path JOIN run_event body ON body.session_id = ? AND body.entry_id IS NOT NULL
    AND body.entry_id = path.parent_id AND body.id < path.record_id
) SELECT * FROM path`;

/** Read-only native identities and scoped custom locators; no Pi manager, Agent or full-body Session cache. */
export class NativeSessionQueries {
  public constructor(private readonly storage: SessionRuntimeStorage) {}

  /** Reads only a native node and its parent by unique identity; navigation never needs its message body. */
  public identity(
    sessionId: string,
    entryId: string,
  ): { id: string; parentId: string | null } | undefined {
    const row = this.storage.sql.get(
      `SELECT run_event.entry_id AS entry_id, run_event.parent_entry_id AS parent_id
       FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?`,
      sessionId,
      entryId,
    );
    return row
      ? { id: rowText(row, "entry_id"), parentId: rowNullableText(row, "parent_id") }
      : undefined;
  }

  /** Yields ancestry from leaf to root; invalid physical parent order is rejected instead of looping. */
  public *ancestors(sessionId: string, leafId: string | null): Generator<NativeEntryLink> {
    if (leafId === null) return;
    let expected: string | null = leafId;
    for (const value of this.storage.sql
      .statement(ancestorPath)
      .iterate(sessionId, leafId, sessionId)) {
      const link = linkFromRow(value as RuntimeRow);
      if (link.id !== expected) throw inconsistent("原生祖先链不连续。");
      expected = link.parentId;
      yield link;
    }
    if (expected !== null) throw inconsistent("原生祖先缺失或父记录顺序无效。");
  }

  /** Tests a specific ancestry relation without reading message content or unrelated branches. */
  public isAncestor(sessionId: string, descendantId: string, ancestorId: string): boolean {
    for (const link of this.ancestors(sessionId, descendantId))
      if (link.id === ancestorId) return true;
    return false;
  }

  /** Collects branch proof once for several product projections, without retaining every structural link. */
  public branchScope(
    sessionId: string,
    leafId: string | null,
    customTypes: ReadonlySet<string>,
  ): NativeBranchScope {
    const entryIds = new Set<string>();
    const customEntries: NativeEntryLink[] = [];
    for (const link of this.ancestors(sessionId, leafId)) {
      entryIds.add(link.id);
      if (link.customType && customTypes.has(link.customType)) customEntries.push(link);
    }
    return { sessionId, leafId, entryIds, customEntries };
  }
}

/** Decodes only a previously selected native row; callers determine identity and query scope first. */
export function parseNativeRow(row: RuntimeRow): SessionEntry {
  return piSessionEntrySchema.parse(
    JSON.parse(rowText(row, "data_json")) as unknown,
  ) as SessionEntry;
}

function linkFromRow(row: RuntimeRow): NativeEntryLink {
  return {
    id: rowText(row, "entry_id"),
    parentId: rowNullableText(row, "parent_id"),
    recordId: rowInteger(row, "record_id").toString(),
    type: rowText(row, "pi_type"),
    role: rowNullableText(row, "role"),
    customType: rowNullableText(row, "custom_type"),
  };
}

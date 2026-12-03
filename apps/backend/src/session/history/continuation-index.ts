import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  CONTINUATION_ENTRY_TYPE,
  ContinuationBranchAnalyzer,
  type ContinuationDetails,
} from "@meerkat/protocol";

/** Branch-local continuation facts; the owning projection replaces this index on non-linear navigation. */
export class SessionContinuationIndex {
  private readonly analysis = new ContinuationBranchAnalyzer();
  private readonly markers = new Map<string, { entryId: string; details: ContinuationDetails }>();

  /** Records only identities and validated marker details, never a second copy of message bodies. */
  public append(entry: SessionEntry): void {
    this.analysis.append(entry);
    if (entry.type === "custom_message" && entry.customType === CONTINUATION_ENTRY_TYPE) {
      const details = this.analysis.result().markers.get(entry.id);
      if (details) this.markers.set(markerKey(details), { entryId: entry.id, details });
    }
  }

  /** Returns the current structural candidate; effective Pi context and execution guards remain separate. */
  public candidate() {
    return this.analysis.result().candidate;
  }

  /** Locates a retained model marker by its immutable details without searching historical markers. */
  public marker(details: ContinuationDetails) {
    return this.markers.get(markerKey(details));
  }
}

function markerKey(details: ContinuationDetails): string {
  return JSON.stringify([
    details.targetEntryId,
    details.rootEntryId,
    details.recoveryOfEntryId ?? null,
  ]);
}

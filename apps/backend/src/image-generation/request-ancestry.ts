import { inconsistent } from "../session/runtime/runtime-sql.js";

interface UserProof {
  id: string;
  parent: UserProof | null;
}

/** Shares structural ancestry proofs; appended User candidates cannot change an already proven prefix. */
export class ImageRequestAncestry {
  private readonly proofs = new Map<string, UserProof | null>();

  public constructor(
    private readonly users: ReadonlySet<string>,
    private readonly ancestors: (entryId: string) => Iterable<{ id: string }>,
  ) {}

  /** Preserves all matching User ancestors, including nested candidates; never reads their message bodies. */
  public contains(entryId: string, userId: string): boolean {
    if (!this.users.has(userId)) throw inconsistent("图片祖先证明超出已选择的用户身份。");
    for (const id of this.usersFor(entryId)) if (id === userId) return true;
    return false;
  }

  /** Iterates matching Users from nearest to oldest; shared immutable links avoid copying nested User sets. */
  public *usersFor(entryId: string): Generator<string> {
    if (!this.users.size) return;
    let proof = this.proofFor(entryId);
    while (proof) {
      yield proof.id;
      proof = proof.parent;
    }
  }

  private proofFor(entryId: string): UserProof | null {
    if (this.proofs.has(entryId)) return this.proofs.get(entryId) ?? null;
    const path: string[] = [];
    let proof: UserProof | null = null;
    for (const link of this.ancestors(entryId)) {
      if (this.proofs.has(link.id)) {
        proof = this.proofs.get(link.id) ?? null;
        break;
      }
      path.push(link.id);
    }
    // A prefix without a new candidate shares its proof; each selected User adds one link.
    for (let index = path.length - 1; index >= 0; index -= 1) {
      const id = path[index];
      if (id === undefined) throw inconsistent("图片祖先证明路径缺失。");
      if (this.users.has(id)) proof = { id, parent: proof };
      this.proofs.set(id, proof);
    }
    return proof;
  }
}

/** Renders a bounded unified diff with line numbers and additions/removals highlighting. */
export function UnifiedDiffView({ patch }: { readonly patch: string }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-muted/10 select-text">
      <div className="min-w-max py-2 font-mono text-[11px] leading-5">
        {parseDiffLines(patch).map((line, index) => (
          <div
            key={`${index}:${line.content}`}
            className={`flex min-h-5 whitespace-pre ${
              line.kind === "added"
                ? "border-l-2 border-emerald-500 bg-emerald-500/10"
                : line.kind === "removed"
                  ? "border-l-2 border-red-500 bg-red-500/10"
                  : line.kind === "meta"
                    ? "bg-muted/60 text-muted-foreground"
                    : "border-l-2 border-transparent"
            }`}
          >
            <span className="w-9 shrink-0 select-none border-r border-border/50 px-1 text-right text-muted-foreground/70">
              {line.oldNumber ?? ""}
            </span>
            <span className="w-9 shrink-0 select-none border-r border-border/50 px-1 text-right text-muted-foreground/70">
              {line.newNumber ?? ""}
            </span>
            <span className="px-3">{line.content || " "}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

type DiffLineKind = "added" | "removed" | "meta" | "context";

interface DiffLine {
  readonly content: string;
  readonly kind: DiffLineKind;
  readonly oldNumber: number | null;
  readonly newNumber: number | null;
}

function parseDiffLines(patch: string): DiffLine[] {
  let oldNumber = 0;
  let newNumber = 0;
  return patch.split("\n").map((content) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(content);
    if (hunk) {
      oldNumber = Number(hunk[1]);
      newNumber = Number(hunk[2]);
      return { content, kind: "meta", oldNumber: null, newNumber: null };
    }
    if (
      content.startsWith("diff ") ||
      content.startsWith("index ") ||
      content.startsWith("--- ") ||
      content.startsWith("+++ ")
    ) {
      return { content, kind: "meta", oldNumber: null, newNumber: null };
    }
    if (content.startsWith("+")) {
      return { content, kind: "added", oldNumber: null, newNumber: newNumber++ };
    }
    if (content.startsWith("-")) {
      return { content, kind: "removed", oldNumber: oldNumber++, newNumber: null };
    }
    return {
      content,
      kind: "context",
      oldNumber: oldNumber++,
      newNumber: newNumber++,
    };
  });
}

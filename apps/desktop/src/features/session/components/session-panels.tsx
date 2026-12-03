import { useState } from "react";
import { Button } from "@/components/ui/button";

/** Simple rename dialog kept outside Pi content state. */
export function RenameSessionDialog({
  initial,
  onCancel,
  onSubmit,
}: {
  readonly initial: string;
  readonly onCancel: () => void;
  readonly onSubmit: (name: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
      <form
        className="w-80 rounded-md border bg-background p-4 shadow-xl"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim()) onSubmit(value.trim());
        }}
      >
        <h2 className="text-sm font-medium">重命名会话</h2>
        <input
          autoFocus
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className="mt-3 h-9 w-full rounded border px-2 text-sm outline-none focus-visible:border-ring"
        />
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            取消
          </Button>
          <Button type="submit" size="sm">
            保存
          </Button>
        </div>
      </form>
    </div>
  );
}

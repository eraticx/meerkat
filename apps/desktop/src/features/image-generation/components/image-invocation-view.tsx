import { useEffect, useReducer, useRef, useState, type ComponentProps } from "react";
import { ImageInvocationReader } from "@meerkat/local-client";
import { useEventCallback } from "@/hooks/use-event-callback";
import { readImageInvocationResult } from "@/features/image-generation/hooks/image-result-reader";
import { Button } from "@/components/ui/button";
import { ImageRequestCard } from "./image-request-card";

type Props = ComponentProps<typeof ImageRequestCard> & { readonly sessionId: string };

/** Holds one running batch's small canonical projection across status refreshes; only new bodies are read. */
export function ImageInvocationView({ sessionId, state, ...props }: Props) {
  const [reader] = useState(() => {
    if (!state.invocationReference) throw new Error("Missing running image reference.");
    return new ImageInvocationReader(sessionId, state.invocationReference);
  });
  const element = useRef<HTMLDivElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const active = useRef<AbortSignal | null>(null);
  const [visible, setVisible] = useState(false);
  const [failure, setFailure] = useState(false);
  const [attempt, retry] = useReducer((value: number) => value + 1, 0);
  const [, update] = useReducer((value: number) => value + 1, 0);
  const current = useEventCallback(() => state);
  const load = useEventCallback(async () => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || (active.current && !active.current.aborted)) return;
    active.current = signal;
    try {
      // A newer preview wakes this loop without aborting a body that the batch still needs.
      while (!signal.aborted && reader.needsRead(current())) {
        await readImageInvocationResult(reader, current(), signal, () => {
          if (!signal.aborted) update();
        });
      }
      if (!signal.aborted) {
        setFailure(false);
        update();
      }
    } catch {
      if (!signal.aborted) setFailure(true);
    } finally {
      if (active.current === signal) active.current = null;
    }
  });
  useEffect(() => {
    const abort = new AbortController();
    lifetime.current = abort;
    return () => abort.abort();
  }, [reader]);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setVisible(true);
      },
      { rootMargin: "400px" },
    );
    if (element.current) observer.observe(element.current);
    return () => observer.disconnect();
  }, []);
  // Status/watermark-only changes do not enqueue a read or remount this component.
  const bodies = JSON.stringify(
    state.invocationReference?.children.flatMap((child) =>
      child.result ? [[child.call.id, child.result]] : [],
    ),
  );
  useEffect(() => {
    if (visible) void load();
  }, [bodies, visible, attempt, load]);

  let projected = state;
  let pending: number[] = [];
  let invalid = false;
  try {
    projected = reader.project(state);
    pending = reader.pendingItems(state);
  } catch {
    invalid = true;
  }
  return (
    <div ref={element} className="min-w-0">
      {pending.length || failure || invalid ? (
        <div className="mb-3 flex items-center gap-2 text-xs text-muted-foreground" role="status">
          {failure || invalid ? (
            <>
              <span>部分图片详情暂时无法读取。</span>
              <Button size="sm" variant="ghost" onClick={() => retry()}>
                重试
              </Button>
            </>
          ) : (
            <span>正在加载第 {pending.map((index) => index + 1).join("、")} 项的结果。</span>
          )}
        </div>
      ) : null}
      <ImageRequestCard state={projected} {...props} />
    </div>
  );
}

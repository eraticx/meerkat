import { useEffect, useRef, useState, type ComponentProps } from "react";
import { LoaderCircle } from "lucide-react";
import { imageInvocationReaderKey } from "@meerkat/local-client";
import type { ImageRequestState } from "@meerkat/protocol";
import { useEventCallback } from "@/hooks/use-event-callback";
import { readImageRequestResult } from "@/features/image-generation/hooks/image-result-reader";
import { Button } from "@/components/ui/button";
import { ImageRequestCard } from "./image-request-card";
import { ImageInvocationView } from "./image-invocation-view";

type Props = ComponentProps<typeof ImageRequestCard> & { readonly sessionId: string };

/** Loads referenced image details near the viewport; late reads cannot replace a different request or branch view. */
export function ImageRequestView({ sessionId, state, ...props }: Props) {
  if (state.invocationReference)
    return (
      <ImageInvocationView
        key={JSON.stringify([
          sessionId,
          state.requestId,
          state.intentEntryId,
          state.userEntryId,
          imageInvocationReaderKey(state.invocationReference),
        ])}
        sessionId={sessionId}
        state={state}
        {...props}
      />
    );
  const key = referenceKey(sessionId, state);
  return key ? (
    <DeferredImageRequestView key={key} sessionId={sessionId} state={state} {...props} />
  ) : (
    <ImageRequestCard state={state} {...props} />
  );
}

/** Changing the immutable locator remounts this reader, releasing old detail state and aborting its queued/in-flight work. */
function DeferredImageRequestView({ sessionId, state, ...props }: Props) {
  const element = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ key: string; state: ImageRequestState } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = referenceKey(sessionId, state);
  const load = useEventCallback(async (expected: string, signal: AbortSignal) => {
    if (referenceKey(sessionId, state) !== expected) return;
    try {
      const result = await readImageRequestResult(sessionId, state, signal);
      if (!signal.aborted) {
        setLoaded({ key: expected, state: result });
        setFailure(null);
      }
    } catch {
      if (!signal.aborted) setFailure(expected);
    }
  });
  useEffect(() => {
    if (!key) return;
    const abort = new AbortController();
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === "undefined") void load(key, abort.signal);
    else {
      observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer?.disconnect();
          void load(key, abort.signal);
        },
        { rootMargin: "400px" },
      );
      if (element.current) observer.observe(element.current);
    }
    return () => {
      abort.abort();
      observer?.disconnect();
    };
  }, [key, load, attempt]);
  if (!state.resultReference) return <ImageRequestCard state={state} {...props} />;
  const ready = loaded?.key === key ? loaded.state : null;
  const { resultReference: pendingReference, ...current } = state;
  void pendingReference;
  return (
    <div ref={element} className="min-w-0">
      {ready ? (
        <ImageRequestCard
          {...props}
          state={{ ...current, request: ready.request, result: ready.result, items: ready.items }}
        />
      ) : (
        <article className="mb-6 flex min-h-24 items-center gap-3 rounded-xl border border-border/60 p-4 text-sm text-muted-foreground">
          {failure === key ? (
            <>
              <span>图片结果暂时无法读取。</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setFailure(null);
                  setAttempt((value) => value + 1);
                }}
              >
                重试
              </Button>
            </>
          ) : (
            <>
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
              <span role="status">正在加载图片结果（{state.summary.actualImageCount} 张）</span>
            </>
          )}
        </article>
      )}
    </div>
  );
}

function referenceKey(sessionId: string, state: ImageRequestState): string | null {
  const reference = state.resultReference;
  return reference
    ? JSON.stringify([
        sessionId,
        state.originSessionId,
        state.requestId,
        state.intentEntryId,
        state.userEntryId,
        state.toolCallId,
        reference,
        state.summary,
      ])
    : null;
}

import { useCallback, useEffect, useRef } from "react";

import type { SessionDisplayFrame } from "@/features/session/state/session-display-frame";
import { useSessionStore } from "@/features/session/state/session-store";
import { watchSessionDisplayFrames } from "./session-runtime-stream";

import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { createSessionFrameBatcher, type SessionFrameBatcher } from "./session-frame-batcher";

interface StreamHandle {
  readonly sessionId: string;
  readonly controller: AbortController;
  readonly ready: Promise<void>;
  readonly batcher: SessionFrameBatcher;
}

interface SessionEventStreamOptions {
  readonly isActive: boolean;
  readonly selectedSessionId: string | null;
  readonly applyFrames: (sessionId: string, frames: readonly SessionDisplayFrame[]) => void;
  readonly setConnected: (sessionId: string, connected: boolean) => void;
  readonly setSessionDraft: (sessionId: string, draft: string) => void;
  readonly setError: (error: string | null) => void;
}

/**
 * Owns the active Session SSE connection and frame-aligned model-delta delivery.
 *
 * @param options - Selected Session state and stable store callbacks.
 * @returns Controls for connecting, disconnecting and applying authoritative snapshots.
 */
export function useSessionEventStream({
  isActive,
  selectedSessionId,
  applyFrames,
  setConnected,
  setSessionDraft,
  setError,
}: SessionEventStreamOptions): {
  connect: (sessionId: string) => Promise<void>;
  disconnect: (sessionId: string) => void;
  refreshSnapshot: (sessionId: string) => Promise<void>;
} {
  const stream = useRef<StreamHandle | null>(null);
  const workspaceActive = useRef(isActive);

  useEffect(() => {
    workspaceActive.current = isActive;
    return () => {
      workspaceActive.current = false;
    };
  }, [isActive]);

  const disconnect = useCallback(
    (sessionId: string): void => {
      const handle = stream.current;
      if (handle?.sessionId !== sessionId) return;
      handle.batcher.cancel();
      handle.controller.abort();
      stream.current = null;
      setConnected(sessionId, false);
    },
    [setConnected],
  );

  const connect = useCallback(
    (sessionId: string): Promise<void> => {
      // 迟到的提交或工作区变更回调不能抢走当前会话的详情流。
      if (!workspaceActive.current || useSessionStore.getState().selectedSessionId !== sessionId)
        return Promise.resolve();
      if (stream.current?.sessionId === sessionId) return stream.current.ready;
      if (stream.current) disconnect(stream.current.sessionId);
      const controller = new AbortController();
      let markReady: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => {
        markReady = resolve;
      });
      const batcher = createSessionFrameBatcher(
        (frames) => applyFrames(sessionId, frames),
        (cause) => {
          if (controller.signal.aborted) return;
          setError(chatWorkspaceErrorMessage(cause));
          controller.abort();
        },
      );
      const handle: StreamHandle = { sessionId, controller, ready, batcher };
      stream.current = handle;
      const getKnownEntry = (id: string, parentId: string | null) => {
        const entry = useSessionStore
          .getState()
          .views[sessionId]?.entries.find((item) => item.id === id);
        return entry && entry.parentId === parentId ? entry : undefined;
      };
      void (async () => {
        let didReceiveSnapshot = false;
        try {
          for await (const frame of watchSessionDisplayFrames(
            sessionId,
            controller.signal,
            getKnownEntry,
          )) {
            // 重连后旧流仍可能交付缓冲帧，不能覆盖新连接的权威快照。
            if (controller.signal.aborted || stream.current !== handle) return;
            if (frame.event === "extension_ui" && frame.data.method === "set_editor_text") {
              setSessionDraft(sessionId, frame.data.text);
            }
            batcher.push(frame);
            if (!didReceiveSnapshot && frame.event === "snapshot") {
              didReceiveSnapshot = true;
              markReady();
            }
          }
        } catch (cause) {
          if (!controller.signal.aborted && stream.current === handle) {
            setError(chatWorkspaceErrorMessage(cause));
          }
        } finally {
          if (controller.signal.aborted || stream.current !== handle) batcher.cancel();
          else batcher.flush();
          if (!didReceiveSnapshot) markReady();
          if (stream.current === handle) {
            setConnected(sessionId, false);
            stream.current = null;
          }
        }
      })();
      return ready;
    },
    [applyFrames, disconnect, setConnected, setSessionDraft, setError],
  );

  // 只让当前详情流的首帧建立已连接状态。后台改名由概览同步，切回时再校正详情。
  const refreshSnapshot = useCallback(
    async (sessionId: string): Promise<void> => {
      if (!workspaceActive.current || useSessionStore.getState().selectedSessionId !== sessionId)
        return;
      disconnect(sessionId);
      await connect(sessionId);
    },
    [connect, disconnect],
  );

  useEffect(() => {
    if (!isActive || !selectedSessionId) {
      if (stream.current) disconnect(stream.current.sessionId);
      return;
    }
    void connect(selectedSessionId);
    return () => disconnect(selectedSessionId);
  }, [connect, disconnect, isActive, selectedSessionId]);

  return { connect, disconnect, refreshSnapshot };
}

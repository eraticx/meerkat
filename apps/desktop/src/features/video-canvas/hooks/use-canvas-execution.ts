import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyCanvasPrompt,
  closeCanvasExecution,
  getCanvasExecution,
  importCanvasImage,
  listCanvasExecutions,
  MeerkatApiError,
  submitCanvasExecution,
} from "@meerkat/local-client";
import type {
  CanvasAction,
  CanvasExecution,
  SubmitCanvasExecutionRequest,
} from "@meerkat/protocol";
import type { CanvasDocument } from "./use-canvas-document";
import { canvasId } from "../state/draft";
import {
  clearPendingCanvasSubmission,
  readPendingCanvasSubmission,
  writePendingCanvasSubmission,
} from "../state/pending";

/** 持久化提交身份、原执行查询和显式重发分开；网络故障不创建隐式付费重试。 */
export function useCanvasExecution(
  projectId: string,
  document: CanvasDocument,
  nodeId: string | null,
) {
  const [pending, setPending] = useState<SubmitCanvasExecutionRequest | null>(null);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<CanvasAction>("generate-image");
  const [allNodes, setAllNodes] = useState(false);
  const [history, setHistory] = useState<CanvasExecution[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [lastExecution, setLastExecution] = useState<CanvasExecution | null>(null);
  const latest = useRef({
    document,
    nodeId,
    action,
    allNodes,
    pending,
    storageBlocked,
    lastExecution,
  });
  latest.current = { document, nodeId, action, allNodes, pending, storageBlocked, lastExecution };
  const busyRef = useRef(false);
  const historyEpoch = useRef(0);
  const historyRows = useRef<CanvasExecution[]>([]);

  const historyPage = useCallback(
    async (append = false, cursor?: string, reset = false) => {
      const current = latest.current;
      if (!current.document.workflow) return;
      const epoch = ++historyEpoch.current;
      const page = await listCanvasExecutions(projectId, {
        ...(current.nodeId && !current.allNodes ? { nodeId: current.nodeId } : {}),
        action: current.action,
        limit: 10,
        ...(cursor ? { cursor } : {}),
      });
      const late =
        reset || append
          ? []
          : await Promise.all(
              historyRows.current
                .filter(
                  (item) =>
                    item.status === "unknown" &&
                    !page.executions.some((fresh) => fresh.executionId === item.executionId),
                )
                .map((item) => getCanvasExecution(projectId, item.executionId)),
            );
      const confirmed = current.lastExecution;
      const confirmedLatest = confirmed
        ? (page.executions.find((item) => item.executionId === confirmed.executionId) ??
          late.find((item) => item.executionId === confirmed.executionId) ??
          (["accepted", "submitting", "running", "unknown"].includes(confirmed.status) ||
          (confirmed.action !== "optimize-prompt" &&
            confirmed.results.some((result) => result.status === "available" && !result.asset))
            ? await getCanvasExecution(projectId, confirmed.executionId)
            : confirmed))
        : null;
      if (epoch !== historyEpoch.current) return;
      if (
        current.nodeId !== latest.current.nodeId ||
        current.action !== latest.current.action ||
        current.allNodes !== latest.current.allNodes
      )
        return;
      const old = reset ? [] : historyRows.current;
      const records = new Map(old.map((item) => [item.executionId, item]));
      for (const item of page.executions) records.set(item.executionId, item);
      for (const item of late) records.set(item.executionId, item);
      const merged = [...records.values()].sort(
        (a, b) => b.createdAt - a.createdAt || b.executionId.localeCompare(a.executionId),
      );
      historyRows.current = merged;
      setHistory(merged);
      if (confirmedLatest)
        setLastExecution((old) =>
          old?.executionId === confirmedLatest.executionId ? confirmedLatest : old,
        );
      if (
        append ||
        reset ||
        old.length === 0 ||
        !page.executions.some((item) =>
          old.some((previous) => previous.executionId === item.executionId),
        )
      )
        setNextCursor(page.nextCursor);
    },
    [projectId],
  );

  const confirm = useCallback(
    async (execution: CanvasExecution) => {
      if (latest.current.pending?.executionId !== execution.executionId) return;
      setLastExecution(execution);
      setAction(execution.action);
      await latest.current.document.refresh();
      await historyPage();
      // 刷新期间可能切换待确认的提交，只清除已确认的原执行。
      if (latest.current.pending?.executionId !== execution.executionId) return;
      const remaining = clearPendingCanvasSubmission(projectId, execution.executionId);
      latest.current.pending = remaining;
      setPending(remaining);
    },
    [historyPage, projectId],
  );

  /** 后台查询只处理查到的回执。用户显式查询时才报告查询失败。 */
  const queryPending = useCallback(
    async (source: "user" | "background") => {
      const original = latest.current.pending;
      if (!original || (source === "background" && busyRef.current)) return;
      if (source === "user") latest.current.document.clearError();
      try {
        const execution = await getCanvasExecution(projectId, original.executionId);
        if (source === "user" || !busyRef.current) await confirm(execution);
      } catch (cause) {
        if (source === "background") return;
        if (cause instanceof MeerkatApiError && cause.code === "CANVAS_EXECUTION_NOT_FOUND") {
          if (latest.current.pending?.executionId === original.executionId)
            throw new Error("后台尚未找到这次提交的执行记录。可以查询或重发本次提交。", {
              cause,
            });
          return;
        }
        throw cause;
      }
    },
    [confirm, projectId],
  );

  const perform = useCallback(async (task: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await task();
    } catch (cause) {
      latest.current.document.report(cause);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  const send = useCallback(
    async (identity: SubmitCanvasExecutionRequest) => {
      latest.current.document.clearError();
      let execution: CanvasExecution;
      try {
        execution = await submitCanvasExecution(projectId, identity);
      } catch (cause) {
        // 仅明确未接收的响应可清除提交身份。
        if (
          cause instanceof MeerkatApiError &&
          [
            "CANVAS_CONFLICT",
            "CANVAS_BUSY",
            "INVALID_REQUEST",
            "MODEL_NOT_FOUND",
            "PROJECT_NOT_FOUND",
            "CANVAS_SCHEMA_OUTDATED",
          ].includes(cause.code)
        ) {
          const remaining = clearPendingCanvasSubmission(projectId, identity.executionId);
          setPending(remaining);
          latest.current.pending = remaining;
        }
        throw cause;
      }
      await confirm(execution);
    },
    [confirm, projectId],
  );

  const start = useCallback(
    (requestedAction: CanvasAction) =>
      perform(async () => {
        const current = latest.current;
        if (current.pending || current.storageBlocked || readPendingCanvasSubmission(projectId))
          throw new Error("请先确认原执行身份，不能隐式新建付费调用。");
        if (!current.nodeId) return;
        const saved = await current.document.flush();
        const identity = {
          executionId: canvasId(),
          workflowId: saved.workflowId,
          nodeId: current.nodeId,
          action: requestedAction,
          expectedRevision: saved.definitionRevision,
        };
        writePendingCanvasSubmission(projectId, identity);
        setPending(identity);
        latest.current.pending = identity;
        await send(identity);
      }),
    [perform, projectId, send],
  );

  const resend = useCallback(
    () =>
      perform(async () => {
        const original = latest.current.pending;
        if (original) {
          writePendingCanvasSubmission(projectId, original);
          await send(original);
        }
      }),
    [perform, projectId, send],
  );
  const importImage = useCallback(
    (file: File) =>
      perform(async () => {
        const current = latest.current;
        if (!current.nodeId) return;
        const saved = await current.document.flush();
        current.document.accept(
          await importCanvasImage(projectId, current.nodeId, saved.definitionRevision, file),
        );
      }),
    [perform, projectId],
  );
  const applyPrompt = useCallback(
    (resultId: string) =>
      perform(async () => {
        const current = latest.current;
        if (!current.nodeId) return;
        const saved = await current.document.flush();
        current.document.accept(
          await applyCanvasPrompt(projectId, current.nodeId, resultId, saved.definitionRevision),
        );
      }),
    [perform, projectId],
  );
  const close = useCallback(
    (execution: CanvasExecution) =>
      perform(async () => {
        await closeCanvasExecution(
          projectId,
          execution.executionId,
          execution.status === "accepted",
        );
        await latest.current.document.refresh();
        await historyPage();
      }),
    [historyPage, perform, projectId],
  );

  useEffect(() => {
    if (!document.workflow?.workflowId) return;
    try {
      const original = readPendingCanvasSubmission(projectId);
      setPending(original);
      latest.current.pending = original;
      if (original) void queryPending("background");
    } catch (cause) {
      setStorageBlocked(true);
      latest.current.storageBlocked = true;
      latest.current.document.report(cause);
    }
  }, [document.workflow?.workflowId, projectId, queryPending]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== `meerkat.video-canvas.pending.v1.${import.meta.env.MODE}.${projectId}`)
        return;
      try {
        const original = readPendingCanvasSubmission(projectId);
        setPending(original);
        latest.current.pending = original;
        setStorageBlocked(false);
        latest.current.storageBlocked = false;
        if (original) void queryPending("background");
      } catch (cause) {
        setStorageBlocked(true);
        latest.current.storageBlocked = true;
        latest.current.document.report(cause);
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [projectId, queryPending]);
  useEffect(() => {
    setHistory([]);
    historyRows.current = [];
    setNextCursor(null);
    void historyPage(false, undefined, true).catch(document.report);
  }, [nodeId, action, allNodes, document.workflow?.workflowId, historyPage, document.report]);
  const loaded = document.workflow !== null;
  useEffect(() => {
    if (!loaded) return;
    const interval = setInterval(
      () => {
        void historyPage().catch(latest.current.document.report);
        if (latest.current.pending) void queryPending("background");
      },
      document.workflow?.summary?.closedAt === null ? 2_000 : 8_000,
    );
    return () => clearInterval(interval);
  }, [
    nodeId,
    action,
    allNodes,
    loaded,
    document.workflow?.summary?.closedAt,
    historyPage,
    queryPending,
  ]);

  return {
    action,
    setAction,
    allNodes,
    setAllNodes,
    history,
    nextCursor,
    busy,
    pending,
    storageBlocked,
    lastExecution,
    start,
    resend,
    queryPending: () => perform(() => queryPending("user")),
    importImage,
    applyPrompt,
    close,
    loadMore: () =>
      nextCursor ? historyPage(true, nextCursor).catch(document.report) : Promise.resolve(),
  };
}
export type CanvasExecutionView = ReturnType<typeof useCanvasExecution>;

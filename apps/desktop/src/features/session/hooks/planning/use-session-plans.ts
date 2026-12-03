import { useEffect, useRef, useState } from "react";
import { executeSessionPlan, saveSessionPlan } from "@meerkat/local-client";
import type { SaveSessionPlanRequest, SessionPlanDocument } from "@meerkat/protocol";
import { useSessionStore } from "@/features/session/state/session-store";
import { hasPlanExecution } from "@/features/session/lib/session-plan-execution";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { checkSessionPlanExecution } from "./session-plan-status";

/** 编辑面板的内存草稿；正文保存成功后释放，删除会话时清除。 */
export interface SessionPlanDraft {
  document: SessionPlanDocument;
  title: string;
  content: string;
  stale: boolean;
}

interface SessionPlanOptions {
  sessionId: string | null;
  isMutating: boolean;
  setIsMutating: (value: boolean) => void;
  refreshSnapshot: (id: string) => Promise<void>;
  setError: (value: string | null) => void;
}

/** 编辑与实施共用工作区的请求状态；失败刷新快照，实施请求绝不自动重发。 */
export function useSessionPlans(options: SessionPlanOptions) {
  const pending = useRef(false);
  const checking = useRef<AbortController | null>(null);
  const [startingPlan, setStartingPlan] = useState<{ sessionId: string; planId: string } | null>(
    null,
  );
  const planDrafts = useRef(new Map<string, SessionPlanDraft>()).current;
  const sessions = useSessionStore((state) => state.sessions);
  useEffect(() => () => checking.current?.abort(), [options.sessionId]);
  useEffect(() => {
    const sessionIds = new Set(sessions.map(({ sessionId }) => sessionId));
    for (const key of planDrafts.keys()) {
      if (!sessionIds.has(key.split(":")[0] ?? "")) planDrafts.delete(key);
    }
  }, [sessions, planDrafts]);
  const available = () => {
    const view = options.sessionId ? useSessionStore.getState().views[options.sessionId] : null;
    return Boolean(
      options.sessionId &&
      !pending.current &&
      !options.isMutating &&
      view?.isConnected &&
      !view.isActive &&
      !view.steering.length &&
      !view.followUp.length,
    );
  };

  /** 保存成功后更新元数据；错误交给编辑面板展示并保留本地输入。 */
  const savePlan = async (
    planId: string,
    value: SaveSessionPlanRequest,
  ): Promise<SessionPlanDocument> => {
    const sessionId = options.sessionId;
    if (!sessionId || !available()) throw new Error("会话正在执行其他操作。");
    pending.current = true;
    options.setIsMutating(true);
    try {
      const plan = await saveSessionPlan(sessionId, planId, value);
      await options.refreshSnapshot(sessionId).catch(() => undefined);
      useSessionStore.getState().rememberPlan(sessionId, plan);
      return plan;
    } finally {
      pending.current = false;
      options.setIsMutating(false);
    }
  };

  /** 按所见版本实施，已接受的版本不重复提交；返回本次请求是否接受，供面板关闭。 */
  const executePlan = async (planId: string, expectedRevision: string): Promise<boolean> => {
    const sessionId = options.sessionId;
    if (!sessionId || !available()) return false;
    const view = useSessionStore.getState().views[sessionId];
    if (!view || hasPlanExecution(view.planExecutions, planId, expectedRevision)) return false;
    const controller = new AbortController();
    checking.current = controller;
    const currentScope = () => {
      const state = useSessionStore.getState();
      const current = state.views[sessionId];
      return (
        state.selectedSessionId === sessionId &&
        current?.isConnected &&
        current.leafId === view.leafId &&
        !current.isActive &&
        !current.steering.length &&
        !current.followUp.length
      );
    };
    const unsubscribe = useSessionStore.subscribe(() => {
      if (!currentScope()) controller.abort();
    });
    pending.current = true;
    setStartingPlan({ sessionId, planId });
    options.setIsMutating(true);
    options.setError(null);
    try {
      // A bounded catalog is not a complete acceptance list. Check only this version before dispatch.
      const accepted = await checkSessionPlanExecution(
        sessionId,
        planId,
        expectedRevision,
        view.leafId,
        controller.signal,
      );
      if (!currentScope()) return false;
      if (accepted) {
        useSessionStore.getState().acceptPlanExecution(sessionId, planId, expectedRevision);
        return false;
      }
      unsubscribe();
      if (!currentScope() || controller.signal.aborted) return false;
      useSessionStore.getState().setActive(sessionId, true);
      const acceptance = await executeSessionPlan(sessionId, planId, expectedRevision);
      useSessionStore.getState().rememberAcceptedRun(sessionId, acceptance.run);
      useSessionStore.getState().acceptPlanExecution(sessionId, planId, expectedRevision);
      if (!useSessionStore.getState().views[sessionId]?.isConnected)
        await options.refreshSnapshot(sessionId).catch(() => undefined);
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      options.setError(chatWorkspaceErrorMessage(error));
      await options.refreshSnapshot(sessionId).catch(() => undefined);
      return false;
    } finally {
      unsubscribe();
      if (checking.current === controller) checking.current = null;
      pending.current = false;
      setStartingPlan(null);
      options.setIsMutating(false);
    }
  };
  return {
    savePlan,
    executePlan,
    planDrafts,
    startingPlanId: startingPlan?.sessionId === options.sessionId ? startingPlan.planId : null,
  };
}

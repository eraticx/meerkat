import { useCallback, useEffect, useRef, useState } from "react";
import {
  getCanvas,
  getCanvasLayout,
  initializeCanvas,
  listCanvasModels,
  MeerkatApiError,
  saveCanvas,
  saveCanvasLayout,
} from "@meerkat/local-client";
import {
  canvasDefinitionSchema,
  canvasLayoutSchema,
  type CanvasDefinition,
  type CanvasExecutionResult,
  type CanvasLayout,
  type CanvasWorkflow,
  type ListCanvasModelsResponse,
} from "@meerkat/protocol";
import { readCanvasDraftBackup, writeCanvasDraftBackup } from "../state/draft-storage";
import { mergeCanvasGeneratedMedia } from "../state/primary-image";

/** 业务草稿已有同步本地备份与执行前显式 flush，自动保存等待用户停手后再落盘。 */
const DRAFT_AUTO_SAVE_DELAY_MS = 3_000;
/** 拖拽与缩放等离散布局操作合并提交，避免微调频繁写入。 */
const LAYOUT_AUTO_SAVE_DELAY_MS = 1_500;

/** 业务草稿与布局独立保存；未保存编辑有即时本地备份，冲突和轮询不会覆盖输入。 */
export function useCanvasDocument(projectId: string) {
  const [workflow, setWorkflow] = useState<CanvasWorkflow | null>(null);
  const [draft, setDraft] = useState<CanvasDefinition>({ nodes: [], references: [] });
  const [layout, setLayout] = useState<CanvasLayout | null>(null);
  const [models, setModels] = useState<ListCanvasModelsResponse>({
    imageModels: [],
    videoModels: [],
    promptModels: [],
  });
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [layoutDirty, setLayoutDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  // 仅在保存成功但请求在途期间出现新草稿时递增，用于重新安排自动保存防抖而不触发失败重试循环。
  const [draftSaveTick, setDraftSaveTick] = useState(0);
  const state = useRef({
    draft,
    layout,
    workflow,
    dirty: false,
    layoutDirty: false,
    conflict: false,
    revision: 0,
    epoch: 0,
  });
  const saveTask = useRef<Promise<CanvasWorkflow> | null>(null);
  const layoutTask = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);
  /** 将结构化校验问题整理成画布提示。 */
  const report = useCallback((cause: unknown) => {
    if (!mounted.current) return;
    if (
      typeof cause === "object" &&
      cause !== null &&
      "issues" in cause &&
      Array.isArray(cause.issues)
    ) {
      const messages = cause.issues.flatMap((issue: unknown) =>
        typeof issue === "object" &&
        issue !== null &&
        "message" in issue &&
        typeof issue.message === "string"
          ? [issue.message]
          : [],
      );
      if (messages.length) {
        setError([...new Set(messages)].join("\n"));
        return;
      }
    }
    setError(cause instanceof Error ? cause.message : "画布操作失败，请重试。");
  }, []);
  const markConflict = useCallback(() => {
    state.current.conflict = true;
    setConflict(true);
  }, []);
  const backup = useCallback(() => {
    const current = state.current;
    if (!current.workflow) return;
    writeCanvasDraftBackup(
      projectId,
      current.dirty || current.layoutDirty
        ? {
            workflowId: current.workflow.workflowId,
            definitionRevision: current.revision,
            definition: current.dirty ? current.draft : null,
            layout: current.layoutDirty ? current.layout : null,
          }
        : null,
    );
  }, [projectId]);

  const accept = useCallback(
    (next: CanvasWorkflow, replaceDraft = false) => {
      const previous = state.current.workflow;
      if (
        !replaceDraft &&
        previous?.workflowId === next.workflowId &&
        next.definitionRevision < previous.definitionRevision
      )
        return;
      state.current.epoch += 1;
      if (!state.current.dirty || replaceDraft) {
        state.current.draft = next.definition;
        state.current.revision = next.definitionRevision;
        state.current.dirty = false;
        setDraft(next.definition);
        setDirty(false);
      } else if (next.definitionRevision !== state.current.revision) {
        const merged =
          !state.current.conflict && previous?.definitionRevision === state.current.revision
            ? mergeCanvasGeneratedMedia(previous, next, state.current.draft)
            : null;
        if (merged) {
          state.current.draft = merged;
          state.current.revision = next.definitionRevision;
          setDraft(merged);
        } else markConflict();
      }
      state.current.workflow = next;
      setWorkflow(next);
      // 首次加载须先读取已有本地备份，不能在恢复前按干净状态删除它。
      if (previous) backup();
    },
    [backup, markConflict],
  );
  const refresh = useCallback(async () => {
    const epoch = state.current.epoch;
    const next = await getCanvas(projectId);
    if (mounted.current && epoch === state.current.epoch && !saveTask.current) accept(next);
    return next;
  }, [accept, projectId]);

  /** 执行单轮草稿保存；保存期间若产生新编辑不立即连发，交由自动保存防抖重新等待。 */
  const saveOnce = useCallback(async (): Promise<CanvasWorkflow> => {
    // 复用在途保存，避免并发提交同一修订版本；内部仍支持一次可恢复的自动主图合并重存。
    if (saveTask.current) return saveTask.current;
    const task = (async (): Promise<CanvasWorkflow> => {
      let retriedPrimary = false;
      try {
        while (true) {
          if (!state.current.workflow) throw new Error("画布尚未加载完成。");
          if (state.current.conflict) throw new Error("画布存在保存冲突，请先解决版本差异。");
          if (!state.current.dirty) return state.current.workflow;
          const input = state.current.draft;
          const revision = state.current.revision;
          // 作废保存前已发出的轮询，旧回包不能推进基础版本或覆盖新主图。
          state.current.epoch += 1;
          setSaving(true);
          try {
            const next = await saveCanvas(projectId, revision, input);
            if (next.definitionRevision < (state.current.workflow?.definitionRevision ?? 0)) {
              if (state.current.dirty && mounted.current) setDraftSaveTick((tick) => tick + 1);
              return state.current.workflow ?? next;
            }
            state.current.revision = next.definitionRevision;
            const hasNewerDraft = state.current.draft !== input;
            if (!hasNewerDraft) {
              state.current.dirty = false;
              setDirty(false);
            }
            accept(next);
            backup();
            if (hasNewerDraft && mounted.current) setDraftSaveTick((tick) => tick + 1);
            return next;
          } catch (cause) {
            if (cause instanceof MeerkatApiError && cause.code === "CANVAS_CONFLICT") {
              if (!retriedPrimary && !state.current.conflict) {
                // 仅对可证明的自动主图更新合并并重存一次，不重试真正的并发编辑。
                accept(await getCanvas(projectId));
                if (!state.current.conflict && state.current.revision > revision) {
                  retriedPrimary = true;
                  continue;
                }
              }
              markConflict();
            }
            throw cause;
          }
        }
      } catch (cause) {
        report(cause);
        throw cause;
      } finally {
        saveTask.current = null;
        if (mounted.current) setSaving(false);
      }
    })();
    saveTask.current = task;
    return task;
  }, [accept, backup, markConflict, projectId, report]);

  /** 显式保存到最新草稿；如有在途保存则等待并继续落盘，供生成、复制和手动保存使用。 */
  const flush = useCallback(async (): Promise<CanvasWorkflow> => {
    while (true) {
      if (saveTask.current) {
        await saveTask.current;
        continue;
      }
      if (!state.current.workflow) throw new Error("画布尚未加载完成。");
      if (state.current.conflict) throw new Error("画布存在保存冲突，请先解决版本差异。");
      if (!state.current.dirty) return state.current.workflow;
      await saveOnce();
    }
  }, [saveOnce]);

  const change = useCallback(
    (update: (current: CanvasDefinition) => CanvasDefinition) => {
      const old = { ...state.current };
      try {
        state.current.draft = canvasDefinitionSchema.parse(update(state.current.draft));
        state.current.dirty = true;
        backup();
        setDraft(state.current.draft);
        setDirty(true);
        return true;
      } catch (cause) {
        state.current = old;
        report(cause);
        return false;
      }
    },
    [backup, report],
  );
  /** 保存同节点的可用媒体为当前结果，Backend 再校验归属、文件及版本。 */
  const selectMedia = useCallback(
    async (nodeId: string, result: CanvasExecutionResult) => {
      if (state.current.conflict) throw new Error("请先处理画布保存冲突，再选择结果。");
      if (state.current.workflow?.lockedNodeIds.includes(nodeId))
        throw new Error("该节点正被执行使用，请等待结束后选择结果。");
      if (!result.available || result.status !== "available" || !result.asset)
        throw new Error("所选结果当前不可用。");
      const node = state.current.draft.nodes.find((item) => item.nodeId === nodeId);
      const type = result.asset.mediaType === "video/mp4" ? "video" : "image";
      if (node?.nodeType !== type) throw new Error("所选结果与目标节点类型不符。");
      if (
        !change((definition) => ({
          ...definition,
          nodes: definition.nodes.map((item) => {
            if (item.nodeId !== nodeId || item.nodeType !== type) return item;
            const next = structuredClone(item);
            next.selectedResultId = result.id;
            next.config.content = null;
            return next;
          }),
        }))
      )
        return;
      await flush();
    },
    [change, flush],
  );

  const changeLayout = useCallback(
    (update: (current: CanvasLayout) => CanvasLayout) => {
      if (!state.current.layout) return;
      const old = { ...state.current };
      try {
        state.current.layout = canvasLayoutSchema.parse(update(state.current.layout));
        state.current.layoutDirty = true;
        backup();
        setLayout(state.current.layout);
        setLayoutDirty(true);
      } catch (cause) {
        state.current = old;
        report(cause);
      }
    },
    [backup, report],
  );
  /** 执行单轮布局保存；在途期间若继续调整布局，结束后按新修订版本重新防抖。 */
  const saveLayoutOnce = useCallback(async (): Promise<void> => {
    if (layoutTask.current) return layoutTask.current;
    const input = state.current.layout;
    if (!input || !state.current.layoutDirty) return;
    if (state.current.conflict) throw new Error("布局存在保存冲突，请先解决版本差异。");
    const task = (async (): Promise<void> => {
      try {
        const next = await saveCanvasLayout(projectId, input.revision, input);
        if (state.current.layout === input) {
          state.current.layout = next;
          state.current.layoutDirty = false;
          setLayout(next);
          setLayoutDirty(false);
        } else if (state.current.layout) {
          state.current.layout = { ...state.current.layout, revision: next.revision };
          setLayout(state.current.layout);
        }
        backup();
      } catch (cause) {
        if (cause instanceof MeerkatApiError && cause.code === "CANVAS_CONFLICT") markConflict();
        report(cause);
        throw cause;
      } finally {
        layoutTask.current = null;
      }
    })();
    layoutTask.current = task;
    return task;
  }, [backup, markConflict, projectId, report]);

  /** 显式保存到最新布局；如有在途保存则等待并继续落盘。 */
  const flushLayout = useCallback(async (): Promise<void> => {
    while (true) {
      if (layoutTask.current) {
        await layoutTask.current;
        continue;
      }
      if (!state.current.layout || !state.current.layoutDirty) return;
      if (state.current.conflict) throw new Error("布局存在保存冲突，请先解决版本差异。");
      await saveLayoutOnce();
    }
  }, [saveLayoutOnce]);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void (async () => {
      try {
        let initial: CanvasWorkflow;
        try {
          initial = await getCanvas(projectId, controller.signal);
        } catch (cause) {
          if (!(cause instanceof MeerkatApiError && cause.code === "CANVAS_NOT_FOUND")) throw cause;
          initial = await initializeCanvas(projectId);
        }
        const [positions, catalog] = await Promise.all([
          getCanvasLayout(projectId, controller.signal),
          listCanvasModels(controller.signal),
        ]);
        if (controller.signal.aborted) return;
        accept(initial, true);
        state.current.layout = positions;
        setLayout(positions);
        setModels(catalog);
        try {
          const saved = readCanvasDraftBackup(projectId);
          if (saved) {
            if (saved.workflowId !== initial.workflowId)
              throw new Error("本地草稿属于另一份工作流，已保留备份，请先处理冲突。");
            if (saved.definition) {
              state.current.draft = saved.definition;
              state.current.dirty = true;
              state.current.revision = saved.definitionRevision;
              setDraft(saved.definition);
              setDirty(true);
            }
            if (saved.layout) {
              state.current.layout = saved.layout;
              state.current.layoutDirty = true;
              setLayout(saved.layout);
              setLayoutDirty(true);
            }
            if (
              (saved.definition && saved.definitionRevision !== initial.definitionRevision) ||
              (saved.layout && saved.layout.revision !== positions.revision)
            )
              markConflict();
          }
        } catch (cause) {
          markConflict();
          report(cause);
        }
      } catch (cause) {
        if (!controller.signal.aborted) report(cause);
      }
    })();
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [accept, markConflict, projectId, report]);

  useEffect(() => {
    if (!dirty || conflict) return;
    const timeout = setTimeout(() => {
      if (saveTask.current) return;
      void saveOnce().catch(() => undefined);
    }, DRAFT_AUTO_SAVE_DELAY_MS);
    return () => clearTimeout(timeout);
  }, [dirty, draft, conflict, draftSaveTick, saveOnce]);
  useEffect(() => {
    if (!layoutDirty || conflict) return;
    const timeout = setTimeout(() => {
      if (layoutTask.current) return;
      void saveLayoutOnce().catch(() => undefined);
    }, LAYOUT_AUTO_SAVE_DELAY_MS);
    return () => clearTimeout(timeout);
  }, [layout, layoutDirty, conflict, saveLayoutOnce]);
  useEffect(() => {
    const saveWhenHidden = () => {
      if (document.visibilityState !== "hidden" || state.current.conflict) return;
      if (state.current.dirty && !saveTask.current) void saveOnce().catch(() => undefined);
      if (state.current.layoutDirty && !layoutTask.current)
        void saveLayoutOnce().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", saveWhenHidden);
    return () => document.removeEventListener("visibilitychange", saveWhenHidden);
  }, [saveOnce, saveLayoutOnce]);
  const loaded = workflow !== null;
  useEffect(() => {
    if (!loaded) return;
    let reading = false;
    const interval = setInterval(
      () => {
        if (reading || saveTask.current) return;
        reading = true;
        void refresh()
          .catch(report)
          .finally(() => {
            reading = false;
          });
      },
      workflow?.summary?.closedAt === null ? 2_000 : 8_000,
    );
    return () => clearInterval(interval);
  }, [loaded, workflow?.summary?.closedAt, refresh, report]);
  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => {
      if (state.current.dirty || state.current.layoutDirty) event.preventDefault();
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, []);

  const resolveConflict = useCallback(
    async (keepLocal: boolean) => {
      const latest = await getCanvas(projectId);
      const positions = await getCanvasLayout(projectId);
      state.current.conflict = false;
      setConflict(false);
      state.current.revision = latest.definitionRevision;
      if (keepLocal) {
        accept(latest);
        if (state.current.layout) {
          state.current.layout = { ...state.current.layout, revision: positions.revision };
          setLayout(state.current.layout);
        }
        backup();
        await flush();
        await flushLayout();
      } else {
        accept(latest, true);
        state.current.layout = positions;
        state.current.layoutDirty = false;
        setLayout(positions);
        setLayoutDirty(false);
        backup();
      }
      setError(null);
    },
    [accept, backup, flush, flushLayout, projectId],
  );

  return {
    workflow,
    draft,
    layout,
    models,
    error,
    dirty,
    layoutDirty,
    saving,
    conflict,
    change,
    selectMedia,
    changeLayout,
    flush,
    flushLayout,
    refresh,
    accept,
    report,
    resolveConflict,
    clearError: () => setError(null),
  };
}
export type CanvasDocument = ReturnType<typeof useCanvasDocument>;

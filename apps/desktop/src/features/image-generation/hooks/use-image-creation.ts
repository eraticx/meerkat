import { useEffect, useMemo, useRef, useState } from "react";
import { getImageRequest, submitImageRequest, MeerkatApiError } from "@meerkat/local-client";
import type { ImageRequest, ImageRequestState, ImageOperation } from "@meerkat/protocol";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { buildSessionBranch, useSessionStore } from "@/features/session/state/session-store";
import { useImageModelCatalog } from "./use-image-model-catalog";
import { useImageOutputSettings, type ImageOutputDraft } from "./use-image-output-settings";
import { useComposerAttachments } from "@/features/session/hooks/use-composer-attachments";
import { regenerationRequest, replacementImageRequest } from "./image-request-drafts";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { useImageHistoryResult } from "./use-image-history-result";

interface PendingSubmission {
  sessionId: string;
  message: string;
  request: ImageRequest;
  attachmentIds: string[];
  navigationEpoch: number;
  clearDraft: boolean;
}

// 保留待确认回执的冻结内容，切换工作区再返回时仍可查询同一请求。
const uncertainSubmissions = new Map<string, PendingSubmission>();
// 按会话记住图片用途；显式退出优先于历史推断，切换会话或页面后仍保留选择。
const sessionImageModes = new Map<string, boolean>();

/** 普通会话的图片参数和冻结提交；来源附件独立于聊天附件与引用。 */
export function useImageCreation(workspace: SessionWorkspace) {
  const [source, setSource] = useState<string | null>(null);
  const [imageMode, setImageMode] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uncertain, setUncertain] = useState<PendingSubmission | null>(null);
  const submitting = useRef(false);
  const readHistoryResult = useImageHistoryResult(workspace);
  const currentWorkspace = useRef(workspace);
  currentWorkspace.current = workspace;
  const imageAttachments = useComposerAttachments(workspace.setError, workspace.navigationEpoch);
  const attachments = imageAttachments.attachments;
  const removeAttachment = imageAttachments.removeAttachment;
  const generationDraft = useRef<{
    message: string;
    selection: string;
    output: ImageOutputDraft;
  } | null>(null);
  const knownLeaves = useRef({
    sessionId: workspace.selectedSessionId,
    leafId: workspace.view?.leafId ?? null,
    epoch: workspace.navigationEpoch,
  });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const { models, selection, setSelectionValue, loadModels } = useImageModelCatalog(
    imageMode || Boolean(workspace.view?.imageRequests.length),
    workspace.setError,
  );
  const selectedModel = models.find(
    (model) => `${model.providerId}:${model.modelId}` === selection,
  );
  const locked =
    isSubmitting ||
    Boolean(uncertain) ||
    workspace.isMutating ||
    workspace.isSendingDraft ||
    imageAttachments.isUploading;
  const {
    count,
    stylePreset,
    aspectRatio,
    resolution,
    setCount,
    setStylePreset,
    setAspectRatio,
    setResolution,
    setAspectRatioEnabled,
    normalizeOutputSettings,
    captureOutputSettings,
    restoreOutputSettings,
    resetOutputSettings,
  } = useImageOutputSettings(selectedModel, locked);
  const entries = workspace.view?.entries;
  const leafId = workspace.view?.leafId ?? null;
  const latestUserEntryId = useMemo(
    () =>
      entries
        ? buildSessionBranch(entries, leafId).findLast(
            (entry) => entry.type === "message" && entry.message.role === "user",
          )?.id
        : undefined,
    [entries, leafId],
  );
  const historyImageMode = Boolean(
    latestUserEntryId &&
    workspace.view?.imageRequests.some(
      (request) => request.onCurrentBranch && request.userEntryId === latestUserEntryId,
    ),
  );

  useEffect(() => {
    const previous = knownLeaves.current;
    const sessionId = workspace.selectedSessionId;
    const leafId = workspace.view?.leafId ?? null;
    let cursor = leafId;
    let appending = cursor === previous.leafId;
    while (cursor && !appending) {
      cursor = workspace.view?.entries.find((entry) => entry.id === cursor)?.parentId ?? null;
      appending = cursor === previous.leafId;
    }
    const explicitNavigation = previous.epoch !== workspace.navigationEpoch;
    const creating = submitting.current && previous.sessionId === null && !explicitNavigation;
    const changed =
      explicitNavigation ||
      (!creating &&
        (previous.sessionId !== sessionId ||
          (previous.leafId !== leafId &&
            !appending &&
            !workspace.view?.isActive &&
            !submitting.current)));
    knownLeaves.current = { sessionId, leafId, epoch: workspace.navigationEpoch };
    // 空白对话首次提交创建会话时，把当前图片用途移交给新会话。
    if (creating && sessionId) sessionImageModes.set(sessionId, imageMode);
    if (changed) {
      generationDraft.current = null;
      setSource(null);
      resetOutputSettings();
      const frozenSources = new Set(
        [...uncertainSubmissions.values()].flatMap((submission) => submission.attachmentIds),
      );
      for (const attachment of imageAttachments.attachments) {
        if (!frozenSources.has(attachment.id))
          void imageAttachments.removeAttachment(attachment.id);
      }
      imageAttachments.setAttachments([]);
    }
    const saved = sessionId ? (uncertainSubmissions.get(sessionId) ?? null) : null;
    setUncertain(saved);
    if (saved) {
      // 返回时只查状态，不重发；恢复旧回执也不清理返回后新写的草稿。
      void getImageRequest(saved.sessionId, saved.request.requestId)
        .then((state) => {
          if (
            state.acceptance !== "accepted" ||
            uncertainSubmissions.get(saved.sessionId) !== saved
          )
            return;
          uncertainSubmissions.delete(saved.sessionId);
          if (useSessionStore.getState().selectedSessionId === saved.sessionId && mounted.current)
            setUncertain(null);
        })
        .catch(() => undefined);
    }
  }, [workspace.selectedSessionId, workspace.view?.leafId, workspace.navigationEpoch]);

  // 快照异步加载后也恢复用途；普通会话和新对话各自恢复自己的状态。
  useEffect(() => {
    const sessionId = workspace.selectedSessionId;
    setImageMode(
      workspace.mode !== "plan" &&
        Boolean(sessionId && (sessionImageModes.get(sessionId) ?? historyImageMode)),
    );
  }, [workspace.selectedSessionId, workspace.navigationEpoch, workspace.mode, historyImageMode]);

  /** 记住当前会话的显式用途选择；空白对话的选择在首次创建会话时移交。 */
  const updateImageMode = (enabled: boolean) => {
    if (workspace.selectedSessionId) sessionImageModes.set(workspace.selectedSessionId, enabled);
    setImageMode(enabled);
  };

  const uploaded = attachments[0];
  const sourceId = source ?? uploaded?.id ?? null;
  const queued = Boolean(workspace.view?.steering.length || workspace.view?.followUp.length);
  const modeDisabledReason =
    workspace.mode === "plan"
      ? "请先退出计划模式再制作图片。"
      : locked
        ? "请先确认当前图片提交状态。"
        : workspace.view?.isActive || queued
          ? "请等待当前回复及队列结束后制作图片。"
          : null;
  const canUseReference = Boolean(
    selectedModel?.imageCapabilities.some((operation) => operation !== "text-to-image"),
  );
  const defaultOperation: ImageOperation = sourceId
    ? source || !selectedModel?.imageCapabilities.includes("image-to-image")
      ? "image-edit"
      : "image-to-image"
    : "text-to-image";
  const capabilityError = !selectedModel
    ? null
    : !selectedModel.imageCapabilities.includes(defaultOperation)
      ? source
        ? "当前模型不支持图片编辑，请选择支持图片编辑的模型。"
        : sourceId
          ? "当前模型不支持参考图，请选择支持图生图或图片编辑的模型。"
          : "当前模型需要来源图片，请先上传参考图或原图。"
      : aspectRatio && !selectedModel.aspectRatios.includes(aspectRatio)
        ? "当前模型不支持所选画面比例，请重新选择。"
        : resolution && !selectedModel.resolutions.includes(resolution)
          ? "当前模型不支持所选分辨率，请重新选择。"
          : null;
  const canSubmit =
    !locked &&
    !workspace.view?.isActive &&
    !queued &&
    workspace.mode !== "plan" &&
    imageMode &&
    Boolean(workspace.draft.trim() && selectedModel) &&
    attachments.length <= 1 &&
    !capabilityError &&
    Boolean(workspace.modelSelection && workspace.agentId);

  /** 图片模式只改变输入用途，保留正文、聊天引用及附件，不发起请求。 */
  const toggleMode = () => {
    if (submitting.current || imageAttachments.isUploading) return;
    if (modeDisabledReason) return;
    if (imageMode) {
      setSource(null);
      generationDraft.current = null;
      for (const attachment of attachments) void removeAttachment(attachment.id);
      updateImageMode(false);
    } else {
      updateImageMode(true);
      loadModels();
    }
    setFocusRequest((value) => value + 1);
  };
  /** 切换图片模型时同步清理不受支持的规格，避免隐藏参数进入新请求。 */
  const setSelection = (value: string) => {
    if (locked) return;
    const next = models.find((model) => `${model.providerId}:${model.modelId}` === value);
    setSelectionValue(value);
    normalizeOutputSettings(next);
  };

  const rememberGenerationDraft = () => {
    generationDraft.current ??= {
      message: workspace.draft,
      selection,
      output: captureOutputSettings(),
    };
  };

  /** 选择明确来源进入编辑；取消恢复原草稿，重复选择不丢失修改要求。 */
  const selectSource = (id: string | null) => {
    if (
      submitting.current ||
      locked ||
      workspace.view?.isActive ||
      workspace.mode === "plan" ||
      queued
    )
      return;
    if (id === sourceId && id) {
      updateImageMode(true);
      setFocusRequest((value) => value + 1);
      return;
    }
    if (id && id !== sourceId) {
      rememberGenerationDraft();
      workspace.setDraft("");
    } else if (!id) {
      const draft = generationDraft.current;
      if (draft) {
        workspace.setDraft(draft.message);
        setSelectionValue(draft.selection);
        restoreOutputSettings(draft.output);
      }
      generationDraft.current = null;
    }
    for (const attachment of attachments) void removeAttachment(attachment.id);
    setSource(id);
    if (id) {
      updateImageMode(true);
      loadModels();
      setFocusRequest((value) => value + 1);
    }
  };
  const prepareSourceUpload = () => {
    if (locked || workspace.view?.isActive) return;
    rememberGenerationDraft();
    setSource(null);
    for (const attachment of attachments) void removeAttachment(attachment.id);
  };
  /** 单张图片作为编辑来源；上传期间导航或切换用途的回执不能污染其他草稿。 */
  const uploadSource = async (files: readonly File[]) => {
    if (
      submitting.current ||
      locked ||
      workspace.view?.isActive ||
      queued ||
      workspace.mode === "plan"
    )
      return;
    if (!canUseReference) {
      workspace.setError("当前模型不支持参考图，请选择支持图生图或图片编辑的模型。");
      return;
    }
    if (files.length !== 1) {
      workspace.setError("一次只能编辑一张来源图片，请选择单张图片。");
      return;
    }
    prepareSourceUpload();
    await imageAttachments.addAttachments(files);
  };
  const resetSettings = () => {
    if (locked) return;
    resetOutputSettings();
  };

  const ownsDraft = (submission: PendingSubmission) =>
    useSessionStore.getState().selectedSessionId === submission.sessionId &&
    currentWorkspace.current.getNavigationEpoch() === submission.navigationEpoch;
  const clearAccepted = (submission: PendingSubmission) => {
    uncertainSubmissions.delete(submission.sessionId);
    if (mounted.current && useSessionStore.getState().selectedSessionId === submission.sessionId)
      setUncertain(null);
    if (!mounted.current || !ownsDraft(submission) || !submission.clearDraft) return;
    currentWorkspace.current.setSessionDraft(submission.sessionId, "");
    setSource(null);
    generationDraft.current = null;
    for (const id of submission.attachmentIds) void removeAttachment(id);
  };
  const markUncertain = (submission: PendingSubmission) => {
    uncertainSubmissions.set(submission.sessionId, submission);
    if (mounted.current && useSessionStore.getState().selectedSessionId === submission.sessionId)
      setUncertain(submission);
  };

  /** 丢失回执先查询；未知时保留冻结内容，显式重提才再次 POST 同一身份。 */
  const send = async (submission: PendingSubmission): Promise<boolean> => {
    uncertainSubmissions.set(submission.sessionId, submission);
    let accepted = false;
    try {
      const acceptance = await submitImageRequest(
        submission.sessionId,
        submission.message,
        submission.request,
        submission.attachmentIds,
      );
      useSessionStore.getState().rememberAcceptedRun(submission.sessionId, acceptance.run);
      clearAccepted(submission);
      accepted = true;
    } catch (error) {
      if (
        error instanceof MeerkatApiError &&
        ["INVALID_REQUEST", "MODEL_NOT_FOUND", "ATTACHMENT_NOT_FOUND", "SESSION_BUSY"].includes(
          error.code,
        )
      ) {
        uncertainSubmissions.delete(submission.sessionId);
        if (
          mounted.current &&
          useSessionStore.getState().selectedSessionId === submission.sessionId
        )
          setUncertain(null);
        if (ownsDraft(submission))
          currentWorkspace.current.setError(chatWorkspaceErrorMessage(error));
        return false;
      }
      try {
        const state = await getImageRequest(submission.sessionId, submission.request.requestId);
        if (state.acceptance === "accepted") {
          clearAccepted(submission);
          accepted = true;
        } else markUncertain(submission);
      } catch {
        markUncertain(submission);
      }
      if (!accepted && ownsDraft(submission))
        currentWorkspace.current.setError(chatWorkspaceErrorMessage(error));
    }
    await currentWorkspace.current.refreshSnapshot(submission.sessionId).catch(() => undefined);
    return accepted;
  };

  /** 提交新图片意图；历史重试使用指定冻结参数且不清理当前输入草稿。 */
  const submit = async (frozen?: { message: string; request: ImageRequest }): Promise<boolean> => {
    if (
      submitting.current ||
      locked ||
      workspace.view?.isActive ||
      queued ||
      workspace.mode === "plan"
    )
      return false;
    if (!frozen && !canSubmit) return false;
    const message = frozen?.message ?? workspace.draft.trim();
    if (!message) return false;
    const epoch = workspace.getNavigationEpoch();
    submitting.current = true;
    setIsSubmitting(true);
    workspace.setError(null);
    try {
      const request =
        frozen?.request ??
        (selectedModel
          ? {
              version: 1 as const,
              requestId: crypto.randomUUID().replaceAll("-", ""),
              operation: defaultOperation,
              ...(source ? { operationConstraint: "image-edit" as const } : {}),
              providerId: selectedModel.providerId,
              modelId: selectedModel.modelId,
              count,
              ...(stylePreset ? { stylePreset } : {}),
              ...(aspectRatio ? { aspectRatio } : {}),
              ...(resolution ? { resolution } : {}),
              ...(sourceId ? { sourceAttachmentId: sourceId } : {}),
            }
          : null);
      if (!request) return false;
      const sessionId = await workspace.ensureChatSession();
      if (
        workspace.getNavigationEpoch() !== epoch ||
        useSessionStore.getState().selectedSessionId !== sessionId
      )
        return false;
      if (uncertainSubmissions.has(sessionId)) return false;
      return await send({
        sessionId,
        message,
        request,
        navigationEpoch: epoch,
        clearDraft: !frozen,
        attachmentIds: !frozen && sourceId === uploaded?.id ? [uploaded.id] : [],
      });
    } catch (error) {
      if (workspace.getNavigationEpoch() === epoch)
        currentWorkspace.current.setError(chatWorkspaceErrorMessage(error));
      return false;
    } finally {
      submitting.current = false;
      if (mounted.current) setIsSubmitting(false);
    }
  };

  /** 使用新的身份重试历史参数，仅允许明确失败且无图片的项。 */
  const regenerate = (
    state: ImageRequestState,
    retry = false,
    options?: { readonly useDefaultAspectRatio?: boolean },
  ) => {
    if (locked || workspace.view?.isActive) return;
    const request = regenerationRequest(state, retry, options?.useDefaultAspectRatio);
    if (!request || !state.result) return;
    if (options?.useDefaultAspectRatio) setAspectRatio(undefined);
    void submit({ message: state.result.prompt, request });
  };
  /** 图片消息替换保留原模型、参数及来源，移除旧重试关联，始终创建新身份。 */
  const replaceMessage = async (saved: ImageRequestState, message: string): Promise<boolean> => {
    if (locked || workspace.view?.isActive) return false;
    const state = saved.resultReference ? await readHistoryResult(saved) : saved;
    if (!state || !mounted.current) return false;
    const request = replacementImageRequest(state);
    return request ? submit({ message, request }) : false;
  };
  const queryUncertain = async () => {
    if (!uncertain || submitting.current) return;
    submitting.current = true;
    setIsSubmitting(true);
    try {
      const state = await getImageRequest(uncertain.sessionId, uncertain.request.requestId);
      if (state.acceptance === "accepted") clearAccepted(uncertain);
      await currentWorkspace.current.refreshSnapshot(uncertain.sessionId);
    } catch (error) {
      if (ownsDraft(uncertain)) currentWorkspace.current.setError(chatWorkspaceErrorMessage(error));
    } finally {
      submitting.current = false;
      if (mounted.current) setIsSubmitting(false);
    }
  };
  const resubmitUncertain = async () => {
    if (!uncertain || submitting.current) return;
    submitting.current = true;
    setIsSubmitting(true);
    try {
      await send(uncertain);
    } finally {
      submitting.current = false;
      if (mounted.current) setIsSubmitting(false);
    }
  };

  return {
    models,
    selectedModel,
    canUseReference,
    capabilityError,
    selection,
    setSelection,
    count,
    setCount,
    stylePreset,
    setStylePreset,
    aspectRatio,
    setAspectRatio,
    resolution,
    setResolution,
    setAspectRatioEnabled,
    resetSettings,
    sourceId,
    setSource: selectSource,
    uploadSource,
    imageMode,
    toggleMode,
    focusRequest,
    modeDisabledReason,
    canSubmit,
    isSubmitting: isSubmitting || imageAttachments.isUploading,
    uncertain,
    submit,
    regenerate,
    replaceMessage,
    queryUncertain,
    resubmitUncertain,
    loadModels,
  };
}

export type ImageCreation = ReturnType<typeof useImageCreation>;

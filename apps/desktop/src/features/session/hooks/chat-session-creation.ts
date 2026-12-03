import { createSession } from "@meerkat/local-client";
import type { CreateSessionRequest } from "@meerkat/protocol";
import { useSessionStore } from "@/features/session/state/session-store";

/**
 * 文字和图片提交共用普通会话创建；等待期间导航时保留已创建记录并拒绝继续发送。
 * @param sessionId 当前输入所属的会话，null 表示空白对话。
 * @param request 普通会话的聊天模型和控制项，缺少模型时为 null。
 * @param navigationEpoch 发送时的导航身份及实时读取函数。
 * @param connect 连接会话事件流，完成后再次校验导航身份。
 * @param onCreated 在选中新会话前移交输入草稿；已有会话不调用。
 * @returns 可安全提交的普通会话 ID。
 */
export async function ensureChatSession(
  sessionId: string | null,
  request: CreateSessionRequest | null,
  navigationEpoch: { readonly value: number; readonly current: () => number },
  connect: (id: string) => Promise<void>,
  onCreated?: (id: string) => void,
): Promise<string> {
  const store = useSessionStore.getState();
  if (store.selectedSessionId !== sessionId || navigationEpoch.current() !== navigationEpoch.value)
    throw new Error("会话已切换，请在当前对话重新发送。");
  if (sessionId) return sessionId;
  if (!request) throw new Error("请先配置并选择聊天模型和智能体。");
  const created = await createSession(request);
  store.upsertSession(created);
  if (
    navigationEpoch.current() !== navigationEpoch.value ||
    useSessionStore.getState().selectedSessionId
  )
    throw new Error("会话已切换，已创建的对话保留，请求尚未发送。");
  onCreated?.(created.sessionId);
  store.selectSession(created.sessionId);
  await connect(created.sessionId);
  if (
    navigationEpoch.current() !== navigationEpoch.value ||
    useSessionStore.getState().selectedSessionId !== created.sessionId
  )
    throw new Error("会话已切换，请在当前对话重新发送。");
  return created.sessionId;
}

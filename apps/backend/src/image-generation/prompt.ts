import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  IMAGE_REQUEST_INTENT,
  type ImageRequest,
  type ImageAcceptance,
  type RunHandle,
} from "@meerkat/protocol";
import { ApiServiceError } from "../server/errors.js";
import { sessionEntry } from "../session/history/session-history.js";
import type { HostOperation } from "../session/host/host-operation.js";
import { startAcceptedPrompt } from "../session/execution/prompt-operation.js";
import type { SessionImageRequests } from "./session.js";
import type { ImageReception } from "./receptions.js";
export interface ImagePromptInput {
  row: ImageReception;
  request: ImageRequest;
  text: string;
  images: ImageContent[];
}

/** Holds Host exclusivity until the intent/User and SQLite reception transaction commits. */
export async function startImagePrompt(
  session: AgentSession,
  operation: HostOperation,
  imageRequests: SessionImageRequests,
  input: ImagePromptInput,
  runHandle: () => RunHandle,
): Promise<ImageAcceptance> {
  const { row, request, text, images } = input;
  let receipt: ImageAcceptance | null = null;
  await startAcceptedPrompt({
    runExclusive: (task) => operation.run("prompt", task),
    prepare: async () => {
      if (request.replacesUserEntryId) {
        const manager = session.sessionManager;
        const currentUserId = imageRequests.currentUserEntryId;
        const user = currentUserId ? sessionEntry(manager, currentUserId) : undefined;
        const intent = user?.parentId ? sessionEntry(manager, user.parentId) : undefined;
        if (
          user?.id !== request.replacesUserEntryId ||
          intent?.type !== "custom" ||
          intent.customType !== IMAGE_REQUEST_INTENT
        )
          throw new ApiServiceError("INVALID_REQUEST", "只能替换当前分支最后一条图片请求。");
        if (intent.parentId) manager.branch(intent.parentId);
        else manager.resetLeaf();
        session.refreshContext();
      }
    },
    prompt: (accepted) => {
      imageRequests.prepare(row, request, (value) => {
        receipt = { ...value, run: runHandle() };
        accepted();
      });
      return session.prompt(text, {
        // 图片描述按原文进入工具执行，不能被斜杠命令或提示词模板接管。
        expandPromptTemplates: false,
        ...(images.length ? { images } : {}),
        preflightResult: () => {
          if (operation.abortRequested) throw new Error("图片请求已停止。");
        },
      });
    },
    onSettled: () => undefined,
  });
  if (!receipt) throw new Error("Image request was not persisted.");
  return receipt;
}

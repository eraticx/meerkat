import { attachmentIdFromText, quotedMessageSummary } from "@meerkat/protocol";
import { createContext, useContext, useMemo, useState } from "react";
import type { PiAgentMessage, PiAssistantMessage, QuotedUserMessage } from "@meerkat/protocol";
import { t } from "@/lib/i18n";

/** 对话轮次结构定义 */
export interface ConversationTurn {
  readonly id: string;
  readonly index: number;
  readonly userEntryId: string;
  readonly userPrompt: string;
  readonly assistantSummary: string;
}

interface ConversationTimelineProps {
  readonly turns: readonly ConversationTurn[];
  readonly streamingTurn?: ConversationTurn | null;
  readonly activeTurnIds?: readonly string[];
  readonly activeTurnId?: string | null;
  readonly onSelectTurn: (turn: ConversationTurn) => void;
}

/**
 * 提取用户消息纯文本；无正文但含图片时返回可读的图片数量预览。
 */
function extractUserText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    const text = content
      .flatMap((block: { type?: string; text?: string }) =>
        block &&
        block.type === "text" &&
        typeof block.text === "string" &&
        !attachmentIdFromText(block.text)
          ? [block.text]
          : [],
      )
      .join("")
      .trim();
    if (text) return text;
    let imageCount = 0;
    for (const block of content as ReadonlyArray<{ type?: string; text?: string }>) {
      if (
        block &&
        (block.type === "image" ||
          (block.type === "text" &&
            typeof block.text === "string" &&
            Boolean(attachmentIdFromText(block.text))))
      ) {
        imageCount += 1;
      }
    }
    if (imageCount > 1) return `[${t("{count} 张图片", { count: imageCount })}]`;
    if (imageCount === 1) return `[${t("图片")}]`;
  }
  return "";
}

/**
 * 提取助理回复的纯文本摘要
 */
function extractAssistantText(message: PiAssistantMessage | null): string {
  if (!message || !Array.isArray(message.content)) return "";
  const texts = message.content.flatMap((block) => {
    if (block.type === "text" && typeof block.text === "string") {
      return [block.text];
    }
    if (block.type === "toolCall") {
      return [`[调用工具: ${block.name}]`];
    }
    return [];
  });
  return texts.join(" ").trim();
}

/**
 * 从分支消息列表中提取对话轮次（Turn）。
 * 每一个 User 消息标识一轮对话的开始，后续的 Assistant 回复聚合为本轮摘要。
 */
export function extractConversationTurns(
  messages: readonly { entryId: string; message: PiAgentMessage }[],
  continuationRoots: ReadonlyMap<string, string> = new Map(),
  quotedMessages: ReadonlyMap<string, QuotedUserMessage> = new Map(),
): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  let currentTurn: {
    id: string;
    index: number;
    userEntryId: string;
    userPrompt: string;
    assistantSummary: string;
  } | null = null;

  for (const { entryId, message } of messages) {
    if (message.role === "user") {
      if (currentTurn) {
        turns.push(currentTurn);
      }
      const quoted = quotedMessages.get(entryId);
      currentTurn = {
        id: entryId,
        index: turns.length,
        userEntryId: entryId,
        userPrompt:
          (quoted ? quotedMessageSummary(quoted) : "") || extractUserText(message.content),
        assistantSummary: "",
      };
    } else if (message.role === "assistant") {
      const root = continuationRoots.get(entryId);
      if (!currentTurn && root) {
        currentTurn = {
          id: root,
          index: turns.length,
          userEntryId: "",
          userPrompt: "",
          assistantSummary: "",
        };
      }
      if (!currentTurn) continue;
      if (root) currentTurn.id = root;
      const text = extractAssistantText(message);
      if (text) {
        currentTurn.assistantSummary = currentTurn.assistantSummary
          ? `${currentTurn.assistantSummary} ${text}`
          : text;
      }
    }
  }

  if (currentTurn) turns.push(currentTurn);

  return turns;
}

/** Updates only the latest turn's preview; persisted summaries are retained between streaming frames. */
export function projectStreamingConversationTurn(
  last: ConversationTurn | undefined,
  streaming: PiAssistantMessage | null,
): ConversationTurn | null {
  const text = extractAssistantText(streaming);
  if (!last || !text) return null;
  return {
    ...last,
    assistantSummary: last.assistantSummary ? `${last.assistantSummary} ${text}` : text,
  };
}

const StreamingTurnContext = createContext<ConversationTurn | null>(null);

/** Only the visible preview consumes live text; the tick list retains its committed turn identities. */
function ConversationTurnPreview({ turn }: { readonly turn: ConversationTurn }) {
  const streaming = useContext(StreamingTurnContext);
  const preview = streaming?.id === turn.id ? streaming : turn;
  return (
    <>
      <div className="text-xs font-semibold text-foreground line-clamp-2 leading-snug break-words">
        {preview.userPrompt ? <span data-locale-skip>{preview.userPrompt}</span> : "无用户提问内容"}
      </div>
      {preview.assistantSummary ? (
        <div
          className="mt-1.5 text-[11px] text-muted-foreground line-clamp-3 leading-relaxed break-words"
          data-locale-skip
        >
          {preview.assistantSummary}
        </div>
      ) : (
        <div className="mt-1.5 text-[11px] text-muted-foreground/60 italic">等待回复中...</div>
      )}
    </>
  );
}

/**
 * 对话时间轴组件（Conversation Timeline）。
 * 位于会话视口左侧，以垂直刻度标尺展示多轮交互，悬停时横线伸长并弹出历史问答预览卡片，点击可定位。
 */
export function ConversationTimeline({
  turns,
  streamingTurn,
  activeTurnIds,
  activeTurnId,
  onSelectTurn,
}: ConversationTimelineProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const ticks = useMemo(
    () =>
      turns.map((turn, index) => {
        const isHovered = hoveredIndex === index;
        const isActive = activeTurnIds ? activeTurnIds.includes(turn.id) : turn.id === activeTurnId;

        // 边缘自适应：顶部和底部的刻度预览浮层避免出界
        const popoverPlacementClass =
          index === 0
            ? "top-0"
            : index === turns.length - 1
              ? "bottom-0"
              : "top-1/2 -translate-y-1/2";

        return (
          <div
            key={turn.id}
            className="group relative flex h-3 items-center cursor-pointer"
            onMouseEnter={() => setHoveredIndex(index)}
            onClick={() => onSelectTurn(turn)}
          >
            {/* 刻度线：默认等宽对齐；当前视口内可见轮次采用中高对比，其余保持轻量；悬停时平滑伸长 */}
            <div
              className={`h-[2.5px] rounded-[1.5px] transition-all duration-200 ease-out ${
                isHovered
                  ? "w-6 bg-foreground"
                  : isActive
                    ? "w-3 bg-muted-foreground/75"
                    : "w-3 bg-border group-hover:w-6 group-hover:bg-foreground"
              }`}
            />

            {/* 悬停预览浮层卡片 */}
            {isHovered ? (
              <div
                className={`pointer-events-none absolute left-8 ${popoverPlacementClass} z-50 w-72 rounded-xl border border-border/80 bg-popover/95 p-3.5 text-left shadow-lg backdrop-blur-xs animate-in fade-in zoom-in-95 duration-150`}
              >
                <ConversationTurnPreview turn={turn} />
              </div>
            ) : null}
          </div>
        );
      }),
    [turns, activeTurnIds, activeTurnId, hoveredIndex, onSelectTurn],
  );

  // 少于 2 轮对话时不展示时间轴，保持界面极简
  if (turns.length < 2) {
    return null;
  }

  return (
    <StreamingTurnContext.Provider value={streamingTurn ?? null}>
      <nav
        aria-label="对话时间轴"
        className="absolute left-3 top-1/2 z-30 -translate-y-1/2 flex max-h-[75vh] flex-col select-none py-3"
        onMouseLeave={() => setHoveredIndex(null)}
      >
        <div className="flex flex-col gap-2">{ticks}</div>
      </nav>
    </StreamingTurnContext.Provider>
  );
}

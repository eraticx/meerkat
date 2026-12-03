/** 长会话全局压缩设置及模型上下文门槛的中英文文案。 */
export const sessionCompactionMessages = {
  长会话压缩: { en: "Long-session compaction", "zh-CN": "长会话压缩" },
  长会话说明: {
    en: "Set when older context is summarized for all project and standalone conversations.",
    "zh-CN": "统一设置项目对话和独立对话中较早上下文的压缩时机。",
  },
  自动压缩: { en: "Automatic compaction", "zh-CN": "自动压缩" },
  自动压缩触发比例: { en: "Trigger when context reaches", "zh-CN": "自动压缩触发比例" },
  自动压缩触发比例说明: {
    en: "Choose an integer from {min}% to {max}%; the default is 80%. Compaction starts after estimated context usage exceeds this percentage. Saved changes apply to subsequent checks without interrupting the current response.",
    "zh-CN":
      "可设为 {min}%–{max}% 的整数，默认 80%。估算用量超过该比例后触发压缩；保存后从下一次判断起生效，不中断当前回复。",
  },
  自动压缩需要模型上下文长度: {
    en: "Automatic compaction requires a context length in the model settings. Manual compaction remains available.",
    "zh-CN": "模型需先填写上下文长度才会启用自动压缩；手动压缩始终可用。",
  },
  近期上下文: { en: "Recent context", "zh-CN": "近期上下文" },
  近期上下文说明: {
    en: "Older conversation is summarized while recent messages are retained. Retention follows the existing compaction settings.",
    "zh-CN": "压缩会概括较早的对话，并尽量保留近期内容；保留量沿用现有压缩设置。",
  },
  长会话设置读取失败: {
    en: "Unable to load long-session settings.",
    "zh-CN": "无法读取长会话设置。",
  },
  长会话设置保存失败: {
    en: "Unable to save long-session settings. Please try again.",
    "zh-CN": "无法保存长会话设置，请重试。",
  },
  "长会话压缩设置格式无效。": {
    en: "Invalid long-session compaction settings.",
    "zh-CN": "长会话压缩设置格式无效。",
  },
} as const;

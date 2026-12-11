/** 输入框队列预览、详情分组与读屏状态的界面文案。 */
export const sessionQueueMessages = {
  队列: { en: "Queue", "zh-CN": "队列" },
  引导: { en: "Steering", "zh-CN": "引导" },
  后续: { en: "Follow-up", "zh-CN": "后续" },
  查看排队消息: { en: "View queued messages", "zh-CN": "查看排队消息" },
  队列为空: { en: "The queue is empty", "zh-CN": "队列为空" },
  "队列中有 {steering} 条引导消息和 {followUp} 条后续消息": {
    en: "{steering} steering and {followUp} follow-up messages queued",
    "zh-CN": "队列中有 {steering} 条引导消息和 {followUp} 条后续消息",
  },
} as const;

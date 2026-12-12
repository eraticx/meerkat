/** 待发送列表、删除操作与读屏状态的界面文案。 */
export const sessionQueueMessages = {
  待发送: { en: "Pending messages", "zh-CN": "待发送" },
  引导: { en: "Steering", "zh-CN": "引导" },
  后续: { en: "Follow-up", "zh-CN": "后续" },
  删除待发送消息: { en: "Delete queued message", "zh-CN": "删除待发送消息" },
  队列为空: { en: "The queue is empty", "zh-CN": "队列为空" },
  "队列中有 {steering} 条引导消息和 {followUp} 条后续消息": {
    en: "{steering} steering and {followUp} follow-up messages queued",
    "zh-CN": "队列中有 {steering} 条引导消息和 {followUp} 条后续消息",
  },
} as const;

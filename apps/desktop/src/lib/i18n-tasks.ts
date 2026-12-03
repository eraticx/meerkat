/** 会话任务组入口、暂停恢复及查询反馈文案。 */
export const taskMessages = {
  任务: { en: "Tasks", "zh-CN": "任务" },
  会话任务: { en: "Session tasks", "zh-CN": "会话任务" },
  当前任务: { en: "Current task", "zh-CN": "当前任务" },
  已暂停: { en: "Paused", "zh-CN": "已暂停" },
  返回任务列表: { en: "Back to tasks", "zh-CN": "返回任务列表" },
  暂无任务组: { en: "No task groups", "zh-CN": "暂无任务组" },
  正在加载任务: { en: "Loading tasks", "zh-CN": "正在加载任务" },
  加载更多任务: { en: "Load more tasks", "zh-CN": "加载更多任务" },
  继续此任务: { en: "Continue this task", "zh-CN": "继续此任务" },
  等待你的回答: { en: "Waiting for your answer", "zh-CN": "等待你的回答" },
  等待审批: { en: "Waiting for approval", "zh-CN": "等待审批" },
  "请继续任务「{title}」（任务组：{groupId}）。先读取最新任务进度，再从中断处继续。": {
    en: "Please continue the task “{title}” (task group: {groupId}). Read its latest progress first, then resume from where it stopped.",
    "zh-CN": "请继续任务「{title}」（任务组：{groupId}）。先读取最新任务进度，再从中断处继续。",
  },
  "任务列表已变化，请重新读取第一页。": {
    en: "The task list changed. Reload it from the first page.",
    "zh-CN": "任务列表已变化，请重新读取第一页。",
  },
  "当前会话中不存在该任务组。": {
    en: "This task group does not exist in the current session.",
    "zh-CN": "当前会话中不存在该任务组。",
  },
} as const;

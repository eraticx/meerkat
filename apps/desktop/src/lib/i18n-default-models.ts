/** 模型设置页面、快速任务用途及关联配置提示的中英文文案。 */
export const defaultModelMessages = {
  模型设置: { en: "Model settings", "zh-CN": "模型设置" },
  快速模型: { en: "Quick model", "zh-CN": "快速模型" },
  自动: { en: "Automatic", "zh-CN": "自动" },
  选择快速模型: { en: "Select quick model", "zh-CN": "选择快速模型" },
  搜索模型或提供商: { en: "Search models or providers", "zh-CN": "搜索模型或提供商" },
  模型配置: { en: "Model configuration", "zh-CN": "模型配置" },
  当前用于: { en: "Currently used for", "zh-CN": "当前用于" },
  会话标题: { en: "Conversation titles", "zh-CN": "会话标题" },
  "Git 提交信息": { en: "Git commit messages", "zh-CN": "Git 提交信息" },
  所选模型已不可用: { en: "Selected model is unavailable", "zh-CN": "所选模型已不可用" },
  暂无可用对话模型: { en: "No chat models available", "zh-CN": "暂无可用对话模型" },
  前往提供商管理: { en: "Go to provider management", "zh-CN": "前往提供商管理" },
  此配置会影响所有使用该模型的场景: {
    en: "This configuration affects every use of this model",
    "zh-CN": "此配置会影响所有使用该模型的场景",
  },
  选择具体模型后可编辑配置: {
    en: "Select a specific model to edit its configuration",
    "zh-CN": "选择具体模型后可编辑配置",
  },
  "所选模型已禁用，将按自动规则选择模型": {
    en: "The selected model is disabled. Automatic selection will be used",
    "zh-CN": "所选模型已禁用，将按自动规则选择模型",
  },
  "该模型用于快速任务，删除后将恢复自动选择": {
    en: "This model is used for quick tasks. Deleting it restores automatic selection",
    "zh-CN": "该模型用于快速任务，删除后将恢复自动选择",
  },
  "用于会话标题和 Git 提交信息，建议选择响应快、成本低的对话模型。": {
    en: "For conversation titles and Git commit messages. Choose a responsive, low-cost chat model.",
    "zh-CN": "用于会话标题和 Git 提交信息，建议选择响应快、成本低的对话模型。",
  },
  "自动命名新对话，按需修复标题。": {
    en: "Names new conversations and repairs titles when needed.",
    "zh-CN": "自动命名新对话，按需修复标题。",
  },
  "在 Git 窗口按当前变更生成提交标题和说明。": {
    en: "Generates a commit title and description from current changes in the Git window.",
    "zh-CN": "在 Git 窗口按当前变更生成提交标题和说明。",
  },
  "自动：标题优先用会话模型，再回退到上次使用或首个可用模型；提交信息优先用上次使用，再回退到首个可用模型。":
    {
      en: "Automatic: titles use the conversation model, then the last-used or first available chat model. Commit messages use the last-used, then the first available chat model.",
      "zh-CN":
        "自动：标题优先用会话模型，再回退到上次使用或首个可用模型；提交信息优先用上次使用，再回退到首个可用模型。",
    },
  "目标模型不存在或已被删除，请重新选择。": {
    en: "The target model no longer exists. Please choose another model.",
    "zh-CN": "目标模型不存在或已被删除，请重新选择。",
  },
  "快速模型配置格式无效。": {
    en: "The quick model configuration is invalid.",
    "zh-CN": "快速模型配置格式无效。",
  },
  "请选择已启用且配置有效的对话模型。": {
    en: "Choose an enabled chat model with a valid configuration.",
    "zh-CN": "请选择已启用且配置有效的对话模型。",
  },
} as const;

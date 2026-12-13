/** 桌面本地终端的控件、确认和错误提示。 */
export const terminalMessages = {
  终端: { en: "Terminal", "zh-CN": "终端" },
  打开终端: { en: "Open terminal", "zh-CN": "打开终端" },
  收起终端: { en: "Hide terminal", "zh-CN": "收起终端" },
  调整终端高度: { en: "Resize terminal", "zh-CN": "调整终端高度" },
  恢复终端高度: { en: "Restore terminal height", "zh-CN": "恢复终端高度" },
  最大化终端: { en: "Maximize terminal", "zh-CN": "最大化终端" },
  终端标签: { en: "Terminal tabs", "zh-CN": "终端标签" },
  新建终端: { en: "New terminal", "zh-CN": "新建终端" },
  "终端 {number}": { en: "Terminal {number}", "zh-CN": "终端 {number}" },
  "启动目录：{path}": { en: "Start directory: {path}", "zh-CN": "启动目录：{path}" },
  启动失败: { en: "Failed to start", "zh-CN": "启动失败" },
  "已退出 ({code})": { en: "Exited ({code})", "zh-CN": "已退出 ({code})" },
  复制选中内容: { en: "Copy selection", "zh-CN": "复制选中内容" },
  粘贴: { en: "Paste", "zh-CN": "粘贴" },
  清屏: { en: "Clear terminal", "zh-CN": "清屏" },
  结束终端: { en: "End terminal", "zh-CN": "结束终端" },
  结束并继续: { en: "End and continue", "zh-CN": "结束并继续" },
  "手动命令使用系统用户权限，不经过 AI 审批，也无法通过会话撤销。": {
    en: "Commands run with your system permissions, without AI approval. Chat undo does not apply.",
    "zh-CN": "手动命令使用系统用户权限，不经过 AI 审批，也无法通过会话撤销。",
  },
  "本机权限 · 无 AI 审批或撤销": {
    en: "Local shell · No AI approval or undo",
    "zh-CN": "本机权限 · 无 AI 审批或撤销",
  },
  "粘贴的内容含有换行，可能立即执行命令。继续粘贴吗？": {
    en: "The text contains line breaks and may run commands immediately. Paste it?",
    "zh-CN": "粘贴的内容含有换行，可能立即执行命令。继续粘贴吗？",
  },
  "结束终端 {number} 及其中运行的程序吗？": {
    en: "End terminal {number} and the programs running in it?",
    "zh-CN": "结束终端 {number} 及其中运行的程序吗？",
  },
  "此操作会结束 {count} 个终端及其中运行的程序，并关闭相关标签。继续吗？": {
    en: "This will end {count} terminal(s) and their programs and close the affected tabs. Continue?",
    "zh-CN": "此操作会结束 {count} 个终端及其中运行的程序，并关闭相关标签。继续吗？",
  },
  "无法结束终端，请重试。": {
    en: "Could not end the terminal. Please try again.",
    "zh-CN": "无法结束终端，请重试。",
  },
  "终端通信失败，请关闭后重新打开。": {
    en: "Terminal communication failed. Close the terminal and open another one.",
    "zh-CN": "终端通信失败，请关闭后重新打开。",
  },
  "最多同时运行 32 个终端，请先结束其他终端。": {
    en: "Up to 32 terminals can run at once. End another terminal first.",
    "zh-CN": "最多同时运行 32 个终端，请先结束其他终端。",
  },
  "启动目录不可用，请重新选择项目或工作树。": {
    en: "Start directory unavailable. Select the project or worktree again.",
    "zh-CN": "启动目录不可用，请重新选择项目或工作树。",
  },
  "无法启动本地终端，请检查目录和系统 Shell。": {
    en: "Could not start the terminal. Check the directory and system shell.",
    "zh-CN": "无法启动本地终端，请检查目录和系统 Shell。",
  },
  "无法获取终端或项目信息，请检查工作位置和后端连接。": {
    en: "Could not load the terminal or project details. Check the workspace and backend connection.",
    "zh-CN": "无法获取终端或项目信息，请检查工作位置和后端连接。",
  },
  "终端输入过长或积压，请稍后分段输入。": {
    en: "Too much input is pending. Wait and send smaller chunks.",
    "zh-CN": "终端输入过长或积压，请稍后分段输入。",
  },
  "无法访问剪贴板，请使用系统复制或粘贴快捷键。": {
    en: "Clipboard unavailable. Use the system copy or paste shortcut.",
    "zh-CN": "无法访问剪贴板，请使用系统复制或粘贴快捷键。",
  },
} as const;

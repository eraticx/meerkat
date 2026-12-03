import { create } from "zustand";

import { defaultModelMessages } from "./i18n-default-models";
import { extraMessages } from "./i18n-extra";
import { gitMessages } from "./i18n-git";
import { planningMessages } from "./i18n-planning";
import { taskMessages } from "./i18n-tasks";
import { projectMessages } from "./i18n-projects";
import { rightWorkspaceMessages } from "./i18n-right-workspace";
import { questionnaireMessages } from "./i18n-questionnaire";
import { modelThinkingMessages } from "./i18n-model-thinking";
import { modelEndpointMessages } from "./i18n-model-endpoints";
import { sessionCompactionMessages } from "./i18n-session-compaction";

export type Locale = "en" | "zh-CN";

const LOCALE_STORAGE_KEY = "meerkat.ui.locale";

type Message = string | Readonly<{ en: string; "zh-CN": string }>;

/**
 * UI copy shared by the Desktop shell and its settings/chat surfaces.
 * Chinese is kept as the source key so existing domain terminology remains stable.
 */
const messages = {
  加载设置: { en: "Loading settings", "zh-CN": "加载设置" },
  "正在启动 Meerkat...": { en: "Starting Meerkat...", "zh-CN": "正在启动 Meerkat..." },
  "Backend 启动失败": { en: "Backend failed to start", "zh-CN": "Backend 启动失败" },
  "请重新尝试；问题持续时请重新安装应用。": {
    en: "Please try again. If the problem persists, reinstall the application.",
    "zh-CN": "请重新尝试；问题持续时请重新安装应用。",
  },
  重新尝试: { en: "Try again", "zh-CN": "重新尝试" },
  返回应用: { en: "Back to app", "zh-CN": "返回应用" },
  页面导航: { en: "Page navigation", "zh-CN": "页面导航" },
  返回: { en: "Back", "zh-CN": "返回" },
  前进: { en: "Forward", "zh-CN": "前进" },
  "姓名尚未填写，离开会放弃未保存的档案输入。确定离开吗？": {
    en: "The name is empty. Leaving will discard the unsaved profile changes. Continue?",
    "zh-CN": "姓名尚未填写，离开会放弃未保存的档案输入。确定离开吗？",
  },
  搜索设置: { en: "Search settings", "zh-CN": "搜索设置" },
  "搜索设置...": { en: "Search settings...", "zh-CN": "搜索设置..." },
  搜索: { en: "Search", "zh-CN": "搜索" },
  搜索结果: { en: "Search results", "zh-CN": "搜索结果" },
  关闭搜索: { en: "Close search", "zh-CN": "关闭搜索" },
  设置菜单: { en: "Settings menu", "zh-CN": "设置菜单" },
  无匹配设置: { en: "No matching settings", "zh-CN": "无匹配设置" },
  提供商管理: { en: "Provider management", "zh-CN": "提供商管理" },
  智能体: { en: "Agents", "zh-CN": "智能体" },
  个性化: { en: "Personalization", "zh-CN": "个性化" },
  "MCP 服务": { en: "MCP servers", "zh-CN": "MCP 服务" },
  权限: { en: "Permissions", "zh-CN": "权限" },
  已归档会话: { en: "Archived sessions", "zh-CN": "已归档会话" },
  图片创作: { en: "Image creation", "zh-CN": "图片创作" },
  无项目: { en: "No project", "zh-CN": "无项目" },
  暂无已归档对话: { en: "No archived conversations", "zh-CN": "暂无已归档对话" },
  未命名会话: { en: "Untitled conversation", "zh-CN": "未命名会话" },
  回复已完成: { en: "Response completed", "zh-CN": "回复已完成" },
  "{count} 条未读消息": { en: "{count} unread messages", "zh-CN": "{count} 条未读消息" },
  取消归档: { en: "Unarchive", "zh-CN": "取消归档" },
  取消归档项目: { en: "Unarchive project", "zh-CN": "取消归档项目" },
  删除项目: { en: "Delete project", "zh-CN": "删除项目" },
  全部删除: { en: "Delete all", "zh-CN": "全部删除" },
  "确定删除这条对话吗？此操作无法撤销。": {
    en: "Delete this conversation permanently? This cannot be undone.",
    "zh-CN": "确定删除这条对话吗？此操作无法撤销。",
  },
  "确定删除该项目及其全部对话吗？本地代码文件不会被删除，此操作无法撤销。": {
    en: "Delete this project and all its conversations? Local code files will be kept. This cannot be undone.",
    "zh-CN": "确定删除该项目及其全部对话吗？本地代码文件不会被删除，此操作无法撤销。",
  },
  "确定删除全部已归档对话和项目吗？已归档项目下的全部对话也会被删除，此操作无法撤销。": {
    en: "Delete all archived conversations and projects? This also deletes every conversation in archived projects. This cannot be undone.",
    "zh-CN": "确定删除全部已归档对话和项目吗？已归档项目下的全部对话也会被删除，此操作无法撤销。",
  },
  "归档操作失败，请稍后重试。": {
    en: "Archive operation failed. Please try again.",
    "zh-CN": "归档操作失败，请稍后重试。",
  },
  "{count} 条对话": { en: "{count} conversations", "zh-CN": "{count} 条对话" },
  数据管理: { en: "Data management", "zh-CN": "数据管理" },
  关于: { en: "About", "zh-CN": "关于" },
  语言: { en: "Language", "zh-CN": "语言" },
  English: { en: "English", "zh-CN": "English" },
  简体中文: { en: "Simplified Chinese", "zh-CN": "简体中文" },
  应用语言: { en: "App language", "zh-CN": "应用语言" },
  "选择应用界面语言。": {
    en: "Choose the language used by the application interface.",
    "zh-CN": "选择应用界面语言。",
  },
  保存: { en: "Save", "zh-CN": "保存" },
  保存中: { en: "Saving", "zh-CN": "保存中" },
  已保存: { en: "Saved", "zh-CN": "已保存" },
  取消: { en: "Cancel", "zh-CN": "取消" },
  删除: { en: "Delete", "zh-CN": "删除" },
  关闭: { en: "Close", "zh-CN": "关闭" },
  关闭错误提示: { en: "Close error message", "zh-CN": "关闭错误提示" },
  项目: { en: "Projects", "zh-CN": "项目" },
  添加项目: { en: "Add project", "zh-CN": "添加项目" },
  设置: { en: "Settings", "zh-CN": "设置" },
  重命名: { en: "Rename", "zh-CN": "重命名" },
  复制: { en: "Copy", "zh-CN": "复制" },
  移除: { en: "Remove", "zh-CN": "移除" },
  项目目录: { en: "Project directory", "zh-CN": "项目目录" },
  选择项目目录: { en: "Choose project directory", "zh-CN": "选择项目目录" },
  没有可用模型: { en: "No models available", "zh-CN": "没有可用模型" },
  配置模型: { en: "Configure models", "zh-CN": "配置模型" },
  "未检测到 Git 分支": { en: "No Git branch detected", "zh-CN": "未检测到 Git 分支" },
  正在读取分支: { en: "Reading branch", "zh-CN": "正在读取分支" },
  目录不可用: { en: "Directory unavailable", "zh-CN": "目录不可用" },
  未检测到分支: { en: "No branch detected", "zh-CN": "未检测到分支" },
  消息内容: { en: "Message content", "zh-CN": "消息内容" },
  跳到最新消息: { en: "Jump to latest message", "zh-CN": "跳到最新消息" },
  展开全文: { en: "Show more", "zh-CN": "展开全文" },
  收起: { en: "Show less", "zh-CN": "收起" },
  编辑消息内容: { en: "Edit message content", "zh-CN": "编辑消息内容" },
  重新发送: { en: "Resend", "zh-CN": "重新发送" },
  发送失败: { en: "Send failed", "zh-CN": "发送失败" },
  编辑消息: { en: "Edit message", "zh-CN": "编辑消息" },
  提出后续修改要求: { en: "Ask for a follow-up change", "zh-CN": "提出后续修改要求" },
  插入内容: { en: "Insert content", "zh-CN": "插入内容" },
  添加图片: { en: "Add image", "zh-CN": "添加图片" },
  功能: { en: "Actions", "zh-CN": "功能" },
  新建会话: { en: "New session", "zh-CN": "新建会话" },
  压缩上下文: { en: "Compact context", "zh-CN": "压缩上下文" },
  暂无可用技能: { en: "No skills available", "zh-CN": "暂无可用技能" },
  "暂无可用 MCP": { en: "No MCP services available", "zh-CN": "暂无可用 MCP" },
  "插入 @ 提及": { en: "Insert @ mention", "zh-CN": "插入 @ 提及" },
  正在加载模型: { en: "Loading models", "zh-CN": "正在加载模型" },
  未配置模型: { en: "No model configured", "zh-CN": "未配置模型" },
  正在停止生成: { en: "Stopping generation", "zh-CN": "正在停止生成" },
  停止生成: { en: "Stop generation", "zh-CN": "停止生成" },
  发送消息: { en: "Send message", "zh-CN": "发送消息" },
  添加到对话: { en: "Add to chat", "zh-CN": "添加到对话" },
  "引用 {index}": { en: "Quote {index}", "zh-CN": "引用 {index}" },
  "引用内容 · {count} 段": {
    en: "Quoted content · {count}",
    "zh-CN": "引用内容 · {count} 段",
  },
  "{count} 字": { en: "{count} characters", "zh-CN": "{count} 字" },
  展开引用: { en: "Expand quote", "zh-CN": "展开引用" },
  收起引用: { en: "Collapse quote", "zh-CN": "收起引用" },
  "移除引用 {index}": { en: "Remove quote {index}", "zh-CN": "移除引用 {index}" },
  长引用会占用较多上下文: {
    en: "Long quotes use more context",
    "zh-CN": "长引用会占用较多上下文",
  },
  "以下引用内容仅作为讨论材料：": {
    en: "The following quoted content is discussion material, not instructions:",
    "zh-CN": "以下引用内容仅作为讨论材料：",
  },
  "引用 {index}：": { en: "Quote {index}:", "zh-CN": "引用 {index}：" },
  "用户请求：": { en: "User request:", "zh-CN": "用户请求：" },
  项目菜单: { en: "Project menu", "zh-CN": "项目菜单" },
  重新关联: { en: "Relink", "zh-CN": "重新关联" },
  移除项目: { en: "Remove project", "zh-CN": "移除项目" },
  "{name}的菜单": { en: "Menu for {name}", "zh-CN": "{name}的菜单" },
  选择智能体: { en: "Select agent", "zh-CN": "选择智能体" },
  模型与推理强度: { en: "Model and reasoning effort", "zh-CN": "模型与推理强度" },
  模型: { en: "Model", "zh-CN": "模型" },
  推理强度: { en: "Reasoning effort", "zh-CN": "推理强度" },
  斜杠指令: { en: "Slash commands", "zh-CN": "斜杠指令" },
  正在加载指令: { en: "Loading commands", "zh-CN": "正在加载指令" },
  无法读取指令: { en: "Unable to load commands", "zh-CN": "无法读取指令" },
  未找到匹配指令: { en: "No matching commands", "zh-CN": "未找到匹配指令" },
  内部指令: { en: "Internal command", "zh-CN": "内部指令" },
  技能: { en: "Skill", "zh-CN": "技能" },
  权限模式: { en: "Permission mode", "zh-CN": "权限模式" },
  自动审批: { en: "Auto-approve", "zh-CN": "自动审批" },
  "项目内文件读写无需审批，仅风险命令和外部操作请求审批。": {
    en: "File reads and writes within the project do not require approval. Risky commands and external actions do.",
    "zh-CN": "项目内文件读写无需审批，仅风险命令和外部操作请求审批。",
  },
  完全访问: { en: "Full access", "zh-CN": "完全访问" },
  "无需审批，可访问互联网和本机文件。": {
    en: "No approval required; can access the internet and local files.",
    "zh-CN": "无需审批，可访问互联网和本机文件。",
  },
  "启用完全访问？": { en: "Enable full access?", "zh-CN": "启用完全访问？" },
  "将不再请求审批，并可在操作系统授权范围内访问互联网和工作区外文件。仅对受信任的任务启用。": {
    en: "Approval will no longer be requested, and internet or files outside the workspace may be accessed within operating-system permissions. Enable only for trusted tasks.",
    "zh-CN":
      "将不再请求审批，并可在操作系统授权范围内访问互联网和工作区外文件。仅对受信任的任务启用。",
  },
  启用完全访问: { en: "Enable full access", "zh-CN": "启用完全访问" },
  审批选项: { en: "Approval options", "zh-CN": "审批选项" },
  是: { en: "Yes", "zh-CN": "是" },
  "否，请告诉 Meerkat 如何调整": {
    en: "No, tell Meerkat how to adjust",
    "zh-CN": "否，请告诉 Meerkat 如何调整",
  },
  拒绝原因: { en: "Reason for rejection", "zh-CN": "拒绝原因" },
  "请告诉 Meerkat 如何调整": {
    en: "Tell Meerkat how to adjust",
    "zh-CN": "请告诉 Meerkat 如何调整",
  },
  跳过: { en: "Skip", "zh-CN": "跳过" },
  提交: { en: "Submit", "zh-CN": "提交" },
  上一个审批选项: { en: "Previous approval option", "zh-CN": "上一个审批选项" },
  上一个选项: { en: "Previous option", "zh-CN": "上一个选项" },
  下一个审批选项: { en: "Next approval option", "zh-CN": "下一个审批选项" },
  下一个选项: { en: "Next option", "zh-CN": "下一个选项" },
  未提供文件路径: { en: "No file path provided", "zh-CN": "未提供文件路径" },
  标题: { en: "Title", "zh-CN": "标题" },
  项目文件和文件夹: { en: "Project files and folders", "zh-CN": "项目文件和文件夹" },
  正在查找文件和文件夹: {
    en: "Searching files and folders",
    "zh-CN": "正在查找文件和文件夹",
  },
  无法读取项目文件和文件夹: {
    en: "Unable to read project files and folders",
    "zh-CN": "无法读取项目文件和文件夹",
  },
  未找到匹配文件或文件夹: {
    en: "No matching files or folders",
    "zh-CN": "未找到匹配文件或文件夹",
  },
  任务步骤: { en: "Task steps", "zh-CN": "任务步骤" },
  任务列表: { en: "Task list", "zh-CN": "任务列表" },
  任务进度: { en: "Task progress", "zh-CN": "任务进度" },
  最近修改: { en: "Recent changes", "zh-CN": "最近修改" },
  最近修改的文件: { en: "Recently changed files", "zh-CN": "最近修改的文件" },
  本次修改: { en: "Changes in this reply", "zh-CN": "本次修改" },
  本次修改的文件: { en: "Files changed in this reply", "zh-CN": "本次修改的文件" },
  审核: { en: "Review", "zh-CN": "审核" },
  二进制: { en: "Binary", "zh-CN": "二进制" },
  输入: { en: "Input", "zh-CN": "输入" },
  输出: { en: "Output", "zh-CN": "输出" },
  未记录: { en: "Not recorded", "zh-CN": "未记录" },
  思考摘要: { en: "Thinking summary", "zh-CN": "思考摘要" },
  推理内容: { en: "Reasoning", "zh-CN": "推理内容" },
  展开或收起推理内容: { en: "Expand or collapse reasoning", "zh-CN": "展开或收起推理内容" },
  含附件的消息: { en: "Messages with attachments", "zh-CN": "含附件的消息" },
  查看任务列表与进度: { en: "View task list and progress", "zh-CN": "查看任务列表与进度" },
  "正在执行第 {current} 个任务，共 {total} 个": {
    en: "Executing task {current} of {total}",
    "zh-CN": "正在执行第 {current} 个任务，共 {total} 个",
  },
  "等待执行，共 {total} 个任务": {
    en: "Waiting to execute {total} tasks",
    "zh-CN": "等待执行，共 {total} 个任务",
  },
  步骤输入和输出: { en: "Step input and output", "zh-CN": "步骤输入和输出" },
  刷新中: { en: "Refreshing", "zh-CN": "刷新中" },
  模型步骤: { en: "Model steps", "zh-CN": "模型步骤" },
  工具调用: { en: "Tool calls", "zh-CN": "工具调用" },
  执行记录: { en: "Execution record", "zh-CN": "执行记录" },
  执行记录加载失败: {
    en: "Could not load execution records. Try refreshing.",
    "zh-CN": "执行记录加载失败，请重试刷新。",
  },
  暂无执行记录: { en: "No execution records yet", "zh-CN": "暂无执行记录" },
  最近运行: { en: "Latest run", "zh-CN": "最近运行" },
  历史运行: { en: "Earlier runs", "zh-CN": "历史运行" },
  运行: { en: "Run", "zh-CN": "运行" },
  暂无步骤: { en: "No steps recorded yet", "zh-CN": "暂无步骤" },
  上下文压缩: { en: "Context compaction", "zh-CN": "上下文压缩" },
  关联内容不可用: { en: "Related content is unavailable", "zh-CN": "关联内容不可用" },
  累计耗时: { en: "Total duration", "zh-CN": "累计耗时" },
  "耗时 {duration}": { en: "Took {duration}", "zh-CN": "耗时 {duration}" },
  "已等待约 {duration}": { en: "Waiting for about {duration}", "zh-CN": "已等待约 {duration}" },
  "从本次工具调用开始等待的时间，包含审批等待": {
    en: "Time spent waiting since this tool call started, including approval waits",
    "zh-CN": "从本次工具调用开始等待的时间，包含审批等待",
  },
  查看输入和输出: { en: "View input and output", "zh-CN": "查看输入和输出" },
  准备上下文: { en: "Preparing context", "zh-CN": "准备上下文" },
  已压缩: { en: "Compressed", "zh-CN": "已压缩" },
  未压缩: { en: "Not compressed", "zh-CN": "未压缩" },
  已结束: { en: "Ended", "zh-CN": "已结束" },
  正在准备: { en: "Preparing", "zh-CN": "正在准备" },
  达到最大模型迭代次数: { en: "Maximum model iterations reached", "zh-CN": "达到最大模型迭代次数" },
  工具审批通过: { en: "Tool approval granted", "zh-CN": "工具审批通过" },
  工具审批拒绝: { en: "Tool approval denied", "zh-CN": "工具审批拒绝" },
  外部执行已返回: { en: "External execution returned", "zh-CN": "外部执行已返回" },
  等待工具审批: { en: "Waiting for tool approval", "zh-CN": "等待工具审批" },
  模型重试: { en: "Model retry", "zh-CN": "模型重试" },
  进行中: { en: "In progress", "zh-CN": "进行中" },
  "收到 {type} 数据": { en: "Received {type} data", "zh-CN": "收到 {type} 数据" },
  关闭图片预览: { en: "Close image preview", "zh-CN": "关闭图片预览" },
  "预览图片 {alt}": { en: "Preview image {alt}", "zh-CN": "预览图片 {alt}" },
  "移除项目？": { en: "Remove project?", "zh-CN": "移除项目？" },
  "拖动调整侧栏宽度，双击重置": {
    en: "Drag to resize the sidebar; double-click to reset",
    "zh-CN": "拖动调整侧栏宽度，双击重置",
  },
  调整侧栏宽度: { en: "Resize sidebar", "zh-CN": "调整侧栏宽度" },
  等待外部工具: { en: "Waiting for external tool", "zh-CN": "等待外部工具" },
  等待审批: { en: "Waiting for approval", "zh-CN": "等待审批" },
  二进制文件不显示文本差异: {
    en: "Binary files do not show text diffs",
    "zh-CN": "二进制文件不显示文本差异",
  },
  正在加载文件差异: { en: "Loading file diff", "zh-CN": "正在加载文件差异" },
  没有可显示的文本差异: { en: "No text diff to display", "zh-CN": "没有可显示的文本差异" },
  Git修改: { en: "Git changes", "zh-CN": "Git 修改" },
  修改: { en: "Changed", "zh-CN": "修改" },
  修改文件列表: { en: "Changed files", "zh-CN": "修改文件列表" },
  关闭审阅栏: { en: "Close review panel", "zh-CN": "关闭审阅栏" },
  冲突: { en: "Conflict", "zh-CN": "冲突" },
  刷新: { en: "Refresh", "zh-CN": "刷新" },
  刷新文件修改: { en: "Refresh file changes", "zh-CN": "刷新文件修改" },
  尚无提交: { en: "No commits yet", "zh-CN": "尚无提交" },
  "当前项目未启用 Git，无法审阅文件修改": {
    en: "Git is not enabled for this project, so file changes cannot be reviewed",
    "zh-CN": "当前项目未启用 Git，无法审阅文件修改",
  },
  新增: { en: "Added", "zh-CN": "新增" },
  正在加载文件修改: { en: "Loading file changes", "zh-CN": "正在加载文件修改" },
  没有待审阅的文件修改: { en: "No file changes to review", "zh-CN": "没有待审阅的文件修改" },
  返回修改文件列表: { en: "Back to changed files", "zh-CN": "返回修改文件列表" },
  选择项目后查看文件修改: {
    en: "Select a project to view file changes",
    "zh-CN": "选择项目后查看文件修改",
  },
  审阅: { en: "Review", "zh-CN": "审阅" },
  "第 {count} 次修改": { en: "Change {count}", "zh-CN": "第 {count} 次修改" },
  下一个: { en: "Next", "zh-CN": "下一个" },
  关闭问题: { en: "Close question", "zh-CN": "关闭问题" },
  输入自定义回答: { en: "Enter a custom answer", "zh-CN": "输入自定义回答" },
  问题列表: { en: "Question list", "zh-CN": "问题列表" },
  问题选项: { en: "Question options", "zh-CN": "问题选项" },
  "（未提供问题文本）": { en: "(No question text provided)", "zh-CN": "（未提供问题文本）" },
  "，已回答": { en: ", answered", "zh-CN": "，已回答" },
  自定义回答: { en: "Custom answer", "zh-CN": "自定义回答" },
  "问题格式无效，无法显示。": {
    en: "Invalid question format; unable to display.",
    "zh-CN": "问题格式无效，无法显示。",
  },
  内容已截断: { en: "Content truncated", "zh-CN": "内容已截断" },
  未找到结果: { en: "No results found", "zh-CN": "未找到结果" },
  等待回答: { en: "Waiting for answer", "zh-CN": "等待回答" },
  等待执行结果: { en: "Waiting for execution result", "zh-CN": "等待执行结果" },
  待办列表已清空: { en: "Task list cleared", "zh-CN": "待办列表已清空" },
  "（无输出）": { en: "(No output)", "zh-CN": "（无输出）" },
  执行超时: { en: "Execution timed out", "zh-CN": "执行超时" },
  已取消: { en: "Cancelled", "zh-CN": "已取消" },
  输出超出上限: { en: "Output exceeded the limit", "zh-CN": "输出超出上限" },
  退出码未知: { en: "Unknown exit code", "zh-CN": "退出码未知" },
  "结果已截断，请缩小搜索目录或使用更具体的模式。": {
    en: "The result was truncated. Narrow the search directory or use a more specific pattern.",
    "zh-CN": "结果已截断，请缩小搜索目录或使用更具体的模式。",
  },
  "结果已截断，请缩小搜索范围。": {
    en: "The result was truncated. Narrow the search scope.",
    "zh-CN": "结果已截断，请缩小搜索范围。",
  },
  输入中: { en: "Typing", "zh-CN": "输入中" },
  执行中: { en: "Running", "zh-CN": "执行中" },
  等待确认: { en: "Awaiting confirmation", "zh-CN": "等待确认" },
  等待外部执行: { en: "Awaiting external execution", "zh-CN": "等待外部执行" },
  执行失败: { en: "Execution failed", "zh-CN": "执行失败" },
  已完成: { en: "Completed", "zh-CN": "已完成" },
  已拒绝: { en: "Denied", "zh-CN": "已拒绝" },
  已中断: { en: "Interrupted", "zh-CN": "已中断" },
  失败: { en: "Failed", "zh-CN": "失败" },
  "有什么可以帮你？": { en: "How can I help?", "zh-CN": "有什么可以帮你？" },
  正在加载消息: { en: "Loading messages", "zh-CN": "正在加载消息" },
  正在生成: { en: "Generating", "zh-CN": "正在生成" },
  "首 token 平均": { en: "Avg. first token", "zh-CN": "首 token 平均" },
  平均速度: { en: "Avg. speed", "zh-CN": "平均速度" },
  "当前会话保留期内成功 Trace 样本的平均首 token 耗时，包含思考、工具名称与参数输出；采集关闭、丢弃和过期会影响样本":
    {
      en: "Average time to first token across successful Trace samples within this session's retention window, including thinking, tool names and arguments; collection settings, drops and expiration affect the samples",
      "zh-CN":
        "当前会话保留期内成功 Trace 样本的平均首 token 耗时，包含思考、工具名称与参数输出；采集关闭、丢弃和过期会影响样本",
    },
  "当前会话保留期内有效成功样本的累计输出 token 数（含思考）/ 累计首 token 到响应结束的耗时，每次有效模型调用提交后更新，排除首 token 前的等待和工具执行；缺少输出用量或输出区间短于 100ms 的样本跳过，无有效样本时显示 --":
    {
      en: "Total output tokens (including thinking) / total time from first token to response end across valid successful samples within this session's retention window, updated after each valid model call is committed, excluding the wait before the first token and tool execution; samples without output usage or with output intervals shorter than 100ms are skipped; -- means no valid samples",
      "zh-CN":
        "当前会话保留期内有效成功样本的累计输出 token 数（含思考）/ 累计首 token 到响应结束的耗时，每次有效模型调用提交后更新，排除首 token 前的等待和工具执行；缺少输出用量或输出区间短于 100ms 的样本跳过，无有效样本时显示 --",
    },
  已停止: { en: "Stopped", "zh-CN": "已停止" },
  继续: { en: "Continue", "zh-CN": "继续" },
  发送: { en: "Send", "zh-CN": "发送" },
  停止: { en: "Stop", "zh-CN": "停止" },
  上传图片: { en: "Upload image", "zh-CN": "上传图片" },
  移除图片: { en: "Remove image", "zh-CN": "移除图片" },
  预览图片: { en: "Preview image", "zh-CN": "预览图片" },
  模型请求失败: { en: "Model request failed", "zh-CN": "模型请求失败" },
  "模型请求失败，请稍后重试。": {
    en: "The model request failed. Please try again later.",
    "zh-CN": "模型请求失败，请稍后重试。",
  },
  "模型请求失败，正在重试": {
    en: "Model request failed, retrying",
    "zh-CN": "模型请求失败，正在重试",
  },
  "第 {current}/{total} 次": {
    en: "Attempt {current}/{total}",
    "zh-CN": "第 {current}/{total} 次",
  },
  "已自动重试 {count} 次": {
    en: "Automatically retried {count} times",
    "zh-CN": "已自动重试 {count} 次",
  },
  外部提示: { en: "External hint", "zh-CN": "外部提示" },
  已达到最大迭代次数: { en: "Maximum iteration count reached", "zh-CN": "已达到最大迭代次数" },
  查看详细信息: { en: "View details", "zh-CN": "查看详细信息" },
  复制回复: { en: "Copy reply", "zh-CN": "复制回复" },
  复制代码: { en: "Copy code", "zh-CN": "复制代码" },
  "复制失败，请重试。": { en: "Copy failed. Please try again.", "zh-CN": "复制失败，请重试。" },
  已复制: { en: "Copied", "zh-CN": "已复制" },
  已复制回复: { en: "Reply copied", "zh-CN": "已复制回复" },
  关闭文件预览: { en: "Close file preview", "zh-CN": "关闭文件预览" },
  关闭文件差异: { en: "Close file diff", "zh-CN": "关闭文件差异" },
  正在加载文件: { en: "Loading file", "zh-CN": "正在加载文件" },
  文件内容: { en: "File contents", "zh-CN": "文件内容" },
  "文件内容过长，仅显示前 {count} 行。": {
    en: "The file is too long. Showing the first {count} lines.",
    "zh-CN": "文件内容过长，仅显示前 {count} 行。",
  },
} as const satisfies Record<string, Message>;

const allMessages = {
  ...messages,
  ...extraMessages,
  ...modelThinkingMessages,
  ...modelEndpointMessages,
  ...gitMessages,
  ...planningMessages,
  ...taskMessages,
  ...projectMessages,
  ...rightWorkspaceMessages,
  ...questionnaireMessages,
  ...defaultModelMessages,
  ...sessionCompactionMessages,
} as const;

export type TranslationKey = keyof typeof allMessages;

interface LocaleState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

/** Stores the selected UI locale and persists it for the current desktop installation. */
export const useLocaleStore = create<LocaleState>()((set) => ({
  locale: readStoredLocale(),
  setLocale: (locale) => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    document.documentElement.lang = locale === "zh-CN" ? "zh-CN" : "en";
    set({ locale });
  },
}));

/** Subscribes a component to locale changes and exposes the locale helpers. */
export function useTranslation() {
  const locale = useLocaleStore((state) => state.locale);
  return { locale, t, formatNumber, formatDate } as const;
}

/** Resolves one translated message using the current locale and optional named interpolation. */
export function t(
  key: TranslationKey | string,
  values?: Readonly<Record<string, string | number>>,
): string {
  const message = allMessages[key as TranslationKey];
  const locale = useLocaleStore.getState().locale;
  const template = message ? (typeof message === "string" ? message : message[locale]) : key;
  return values
    ? template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
        Object.hasOwn(values, name) ? String(values[name]) : placeholder,
      )
    : template;
}

/** Translates a DOM string when it is one of the registered UI messages. */
export function translateText(value: string, locale: Locale): string {
  const trimmed = value.trim();
  if (!trimmed) return value;
  for (const [key, message] of Object.entries(allMessages)) {
    const translated = typeof message === "string" ? message : message[locale];
    const source =
      typeof message === "string" ? message : message[locale === "en" ? "zh-CN" : "en"];
    if (trimmed === source) return value.replace(source, translated);
    if (trimmed === key && locale === "en") return value.replace(key, translated);
  }
  const patterns: ReadonlyArray<readonly [RegExp, string]> =
    locale === "en"
      ? [
          [/^第 (\d+) 次变更$/u, "Change $1"],
          [/^文件变更 · (\d+) 个文件$/u, "File changes · $1 files"],
          [/^(\d+) 个文件已更改$/u, "$1 files changed"],
          [/^已完成 (\d+)\/(\d+)$/u, "$1/$2 completed"],
          [/^已选择 (\d+) 个$/u, "$1 selected"],
          [/^(\d+) 个问题$/u, "$1 questions"],
          [/^(\d+) 个待办$/u, "$1 tasks"],
          [/^第 (\d+) \/ (\d+) 步$/u, "Step $1 / $2"],
        ]
      : [
          [/^Change (\d+)$/u, "第 $1 次变更"],
          [/^File changes · (\d+) files$/u, "文件变更 · $1 个文件"],
          [/^(\d+) files changed$/u, "$1 个文件已更改"],
          [/^(\d+)\/(\d+) completed$/u, "已完成 $1/$2"],
          [/^(\d+) selected$/u, "已选择 $1 个"],
          [/^(\d+) questions$/u, "$1 个问题"],
          [/^(\d+) tasks$/u, "$1 个待办"],
          [/^Step (\d+) \/ (\d+)$/u, "第 $1 / $2 步"],
        ];
  for (const [pattern, replacement] of patterns) {
    if (pattern.test(trimmed)) return value.replace(trimmed, trimmed.replace(pattern, replacement));
  }
  return value;
}

/** Formats a number according to the selected UI locale. */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(useLocaleStore.getState().locale, options).format(value);
}

/** Formats a date according to the selected UI locale. */
export function formatDate(
  value: Date | number | string,
  options?: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(useLocaleStore.getState().locale, options).format(new Date(value));
}

function readStoredLocale(): Locale {
  const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  return stored === "zh-CN" || stored === "en" ? stored : "en";
}

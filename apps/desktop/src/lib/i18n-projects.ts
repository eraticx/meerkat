/** Messages for sidebar actions, project dialogs and directory pickers. */
export const projectMessages = {
  编辑项目: { en: "Edit project", "zh-CN": "编辑项目" },
  项目操作: { en: "Project actions", "zh-CN": "项目操作" },
  "删除项目「{name}」？": { en: "Delete project “{name}”?", "zh-CN": "删除项目「{name}」？" },
  "该项目下的所有对话将被永久删除，本地项目文件会保留。": {
    en: "All conversations in this project will be permanently deleted. Local project files will be kept.",
    "zh-CN": "该项目下的所有对话将被永久删除，本地项目文件会保留。",
  },
  置顶: { en: "Pin", "zh-CN": "置顶" },
  取消置顶: { en: "Unpin", "zh-CN": "取消置顶" },
  已置顶: { en: "Pinned", "zh-CN": "已置顶" },
  置顶会话: { en: "Pinned conversations", "zh-CN": "置顶会话" },
  "展开显示（{count} 条）": { en: "Show {count} more", "zh-CN": "展开显示（{count} 条）" },
  独立对话: { en: "Standalone conversation", "zh-CN": "独立对话" },
  暂无独立对话: { en: "No standalone conversations", "zh-CN": "暂无独立对话" },
  暂无未置顶的独立对话: {
    en: "No unpinned standalone conversations",
    "zh-CN": "暂无未置顶的独立对话",
  },
  无匹配对话: { en: "No matching conversations", "zh-CN": "无匹配对话" },
  "置顶对话 {name}": { en: "Pin conversation {name}", "zh-CN": "置顶对话 {name}" },
  "取消置顶对话 {name}": { en: "Unpin conversation {name}", "zh-CN": "取消置顶对话 {name}" },
  "置顶状态格式无效。": { en: "Invalid pin status.", "zh-CN": "置顶状态格式无效。" },
  "调整“{name}”的项目信息": {
    en: "Edit project details for “{name}”",
    "zh-CN": "调整“{name}”的项目信息",
  },
  项目名称: { en: "Project name", "zh-CN": "项目名称" },
  "项目名称不能为空。": {
    en: "Project name cannot be empty.",
    "zh-CN": "项目名称不能为空。",
  },
  "项目名称不能超过 {max} 个字符。": {
    en: "Project name cannot exceed {max} characters.",
    "zh-CN": "项目名称不能超过 {max} 个字符。",
  },
  "项目名称仅用于展示，不会重命名本地目录。": {
    en: "The project name is for display only. Renaming it does not rename local directories.",
    "zh-CN": "项目名称仅用于展示，不会重命名本地目录。",
  },
  "项目名称或目录格式无效。": {
    en: "Invalid project name or directory format.",
    "zh-CN": "项目名称或目录格式无效。",
  },
  添加项目目录: { en: "Add project directories", "zh-CN": "添加项目目录" },
  主要: { en: "Primary", "zh-CN": "主要" },
  设为主要: { en: "Set as primary", "zh-CN": "设为主要" },
  "将 {name} 设为主要目录": {
    en: "Set {name} as the primary directory",
    "zh-CN": "将 {name} 设为主要目录",
  },
  "移除目录 {name}": { en: "Remove directory {name}", "zh-CN": "移除目录 {name}" },
  "移除目录绑定，保留本地文件": {
    en: "Remove directory binding and keep local files",
    "zh-CN": "移除目录绑定，保留本地文件",
  },
  项目目录路径: { en: "Project directory path", "zh-CN": "项目目录路径" },
  输入目录路径: { en: "Enter a directory path", "zh-CN": "输入目录路径" },
  添加目录: { en: "Add directory", "zh-CN": "添加目录" },
  "最多添加 20 个已有目录。命令默认在主要目录执行，AI 可访问所有绑定目录。": {
    en: "Add up to 20 existing directories. Commands run in the primary directory by default. AI can access all linked directories.",
    "zh-CN": "最多添加 20 个已有目录。命令默认在主要目录执行，AI 可访问所有绑定目录。",
  },
  "一个项目最多添加 20 个目录。": {
    en: "A project can have up to 20 directories.",
    "zh-CN": "一个项目最多添加 20 个目录。",
  },
  "无法打开目录选择器，请直接输入路径。": {
    en: "Unable to open the directory picker. Enter the path manually.",
    "zh-CN": "无法打开目录选择器，请直接输入路径。",
  },
  "项目内有会话正在运行，只能新增目录；移除目录或更换主要目录请等会话结束后再保存。": {
    en: "A session in this project is running, so you can only add directories. Wait for it to finish before removing directories or changing the primary directory.",
    "zh-CN": "项目内有会话正在运行，只能新增目录；移除目录或更换主要目录请等会话结束后再保存。",
  },
  "运行中的会话会在当前任务结束后使用新增目录。": {
    en: "Running sessions will use the added directories after their current task finishes.",
    "zh-CN": "运行中的会话会在当前任务结束后使用新增目录。",
  },
  "项目内有会话正在运行或有待发送消息，请结束后再保存。": {
    en: "A session in this project is running or has queued messages. Finish it or clear the queue before saving.",
    "zh-CN": "项目内有会话正在运行或有待发送消息，请结束后再保存。",
  },
  "目录变更会应用于后续会话操作，本地文件保留。": {
    en: "Directory changes apply to subsequent session actions. Local files are kept.",
    "zh-CN": "目录变更会应用于后续会话操作，本地文件保留。",
  },
  "已有会话绑定其他仓库的工作树，请先将这些会话切回项目目录，再更换主要目录。": {
    en: "Some sessions use worktrees from another repository. Switch them back to the project directory before changing the primary directory.",
    "zh-CN": "已有会话绑定其他仓库的工作树，请先将这些会话切回项目目录，再更换主要目录。",
  },
} as const;

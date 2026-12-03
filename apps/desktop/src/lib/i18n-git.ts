/** File review and Git mutation messages kept separate from the core locale module. */
export const gitMessages = {
  "文件变更 · {count} 个文件": {
    en: "File changes · {count} files",
    "zh-CN": "文件变更 · {count} 个文件",
  },
  本次变更: { en: "Changes in this reply", "zh-CN": "本次变更" },
  变更文件列表: { en: "Changed files", "zh-CN": "变更文件列表" },
  返回变更文件列表: { en: "Back to changed files", "zh-CN": "返回变更文件列表" },
  "第 {count} 次变更": { en: "Change {count}", "zh-CN": "第 {count} 次变更" },
  "行数按每次变更累计，差异按变更顺序展示。": {
    en: "Line counts sum each change; diffs are shown in operation order.",
    "zh-CN": "行数按每次变更累计，差异按变更顺序展示。",
  },
  行数未知: { en: "Line counts unavailable", "zh-CN": "行数未知" },
  仅统计已知行数: { en: "Known line counts only", "zh-CN": "仅统计已知行数" },
  "文件采集达到上限，可能还有未记录的变更。": {
    en: "File capture reached its limit; some changes may not be recorded.",
    "zh-CN": "文件采集达到上限，可能还有未记录的变更。",
  },
  "文件超过 200 KiB，未保存文本差异。": {
    en: "The file exceeds 200 KiB; no text diff was saved.",
    "zh-CN": "文件超过 200 KiB，未保存文本差异。",
  },
  "本次命令的文本快照达到上限，未保存此文件的文本差异。": {
    en: "This command reached its text snapshot limit; no text diff was saved for this file.",
    "zh-CN": "本次命令的文本快照达到上限，未保存此文件的文本差异。",
  },
  "无法读取变更前的文件内容，未保存文本差异。": {
    en: "The previous file content could not be read; no text diff was saved.",
    "zh-CN": "无法读取变更前的文件内容，未保存文本差异。",
  },
  "此变更没有可用的文本快照。": {
    en: "No text snapshot is available for this change.",
    "zh-CN": "此变更没有可用的文本快照。",
  },
  "该文件已删除，当前原文不存在。请切换到差异查看删除内容。": {
    en: "This file was deleted and has no current content. Switch to Diff to view the deletion.",
    "zh-CN": "该文件已删除，当前原文不存在。请切换到差异查看删除内容。",
  },
  "回复期间 {count} 个文件发生变化": {
    en: "{count} files changed during the response",
    "zh-CN": "回复期间 {count} 个文件发生变化",
  },
  工作区变化: { en: "Workspace changes", "zh-CN": "工作区变化" },
  累计变更: { en: "Cumulative changes", "zh-CN": "累计变更" },
  文件视图: { en: "File view", "zh-CN": "文件视图" },
  差异: { en: "Diff", "zh-CN": "差异" },
  原文: { en: "Content", "zh-CN": "原文" },
  查看当前文件内容: { en: "View current file content", "zh-CN": "查看当前文件内容" },
  选择项目后查看文件内容: {
    en: "Select a project to view file content",
    "zh-CN": "选择项目后查看文件内容",
  },
  文件内容为空: { en: "This file is empty", "zh-CN": "文件内容为空" },
  "该记录来自回复期间的工作区变化，无法确认修改来源。": {
    en: "This record contains workspace changes observed during the response; their source is unknown.",
    "zh-CN": "该记录来自回复期间的工作区变化，无法确认修改来源。",
  },
  "行数按每次修改累计，差异按修改顺序展示。": {
    en: "Line counts sum each change; diffs are shown in modification order.",
    "zh-CN": "行数按每次修改累计，差异按修改顺序展示。",
  },
  "第 {count} 次修改": { en: "Change {count}", "zh-CN": "第 {count} 次修改" },
  提交修改: { en: "Commit changes", "zh-CN": "提交修改" },
  提交信息: { en: "Commit message", "zh-CN": "提交信息" },
  "提交信息（留空将自动生成）": {
    en: "Commit message (leave blank to generate)",
    "zh-CN": "提交信息（留空将自动生成）",
  },
  提交并推送: { en: "Commit and push", "zh-CN": "提交并推送" },
  正在提交并推送: { en: "Committing and pushing", "zh-CN": "正在提交并推送" },
  "提交已完成，但推送失败：{reason}": {
    en: "The commit succeeded, but the push failed: {reason}",
    "zh-CN": "提交已完成，但推送失败：{reason}",
  },
  "会话运行期间无法执行 Git 写操作。": {
    en: "Git write operations are unavailable while the session is running.",
    "zh-CN": "会话运行期间无法执行 Git 写操作。",
  },
  推送: { en: "Push", "zh-CN": "推送" },
  推送修改: { en: "Push changes", "zh-CN": "推送修改" },
  "提交 {count} 个文件修改到 {branch}": {
    en: "Commit changes in {count} files to {branch}",
    "zh-CN": "提交 {count} 个文件修改到 {branch}",
  },
  包含未暂存的修改: {
    en: "Include unstaged changes",
    "zh-CN": "包含未暂存的修改",
  },
  没有已暂存的修改: {
    en: "There are no staged changes.",
    "zh-CN": "没有已暂存的修改",
  },
  存在未解决的冲突: {
    en: "Resolve conflicts before committing.",
    "zh-CN": "存在未解决的冲突",
  },
  "推送 {branch} 到 {upstream}": {
    en: "Push {branch} to {upstream}",
    "zh-CN": "推送 {branch} 到 {upstream}",
  },
  "当前分支 {branch} 尚未配置上游": {
    en: "Branch {branch} has no upstream yet",
    "zh-CN": "当前分支 {branch} 尚未配置上游",
  },
  选择远端: { en: "Choose remote", "zh-CN": "选择远端" },
  设置为该分支的上游: {
    en: "Set as the upstream for this branch",
    "zh-CN": "设置为该分支的上游",
  },
  "本地领先远端 {count} 个提交": {
    en: "Local branch is {count} commits ahead",
    "zh-CN": "本地领先远端 {count} 个提交",
  },
  "本地落后远端 {count} 个提交": {
    en: "Local branch is {count} commits behind",
    "zh-CN": "本地落后远端 {count} 个提交",
  },
  当前分支已是最新: {
    en: "The current branch is already up to date.",
    "zh-CN": "当前分支已是最新",
  },
  当前项目没有配置远端仓库: {
    en: "No Git remote is configured for this project.",
    "zh-CN": "当前项目没有配置远端仓库",
  },
  "当前项目未启用 Git。": {
    en: "Git is not enabled for this project.",
    "zh-CN": "当前项目未启用 Git。",
  },
  "提交和推送仅支持登记为项目的 Git 仓库根目录。": {
    en: "Commit and push require the registered project to be the Git repository root.",
    "zh-CN": "提交和推送仅支持登记为项目的 Git 仓库根目录。",
  },
  "存在未解决的冲突，请处理后重试。": {
    en: "Resolve the current conflicts and try again.",
    "zh-CN": "存在未解决的冲突，请处理后重试。",
  },
  "没有可提交的修改。": {
    en: "There are no changes to commit.",
    "zh-CN": "没有可提交的修改。",
  },
  "当前没有可推送的本地分支。": {
    en: "There is no local branch to push.",
    "zh-CN": "当前没有可推送的本地分支。",
  },
  "选择的 Git 远端不存在，请刷新后重试。": {
    en: "The selected Git remote no longer exists. Refresh and try again.",
    "zh-CN": "选择的 Git 远端不存在，请刷新后重试。",
  },
  "当前分支尚未配置上游，请选择远端后推送。": {
    en: "This branch has no upstream. Choose a remote before pushing.",
    "zh-CN": "当前分支尚未配置上游，请选择远端后推送。",
  },
  "提交失败，请检查 Git 用户信息或提交钩子后重试。": {
    en: "Commit failed. Check your Git identity or commit hooks and try again.",
    "zh-CN": "提交失败，请检查 Git 用户信息或提交钩子后重试。",
  },
  "提交已创建，但暂存区状态刷新失败，请在终端检查 Git 状态。": {
    en: "The commit was created, but the index could not be refreshed. Check Git status in a terminal.",
    "zh-CN": "提交已创建，但暂存区状态刷新失败，请在终端检查 Git 状态。",
  },
  "推送失败，请检查网络、Git 凭证及远端分支状态。": {
    en: "Push failed. Check the network, Git credentials, and remote branch state.",
    "zh-CN": "推送失败，请检查网络、Git 凭证及远端分支状态。",
  },
  正在提交: { en: "Committing", "zh-CN": "正在提交" },
  正在推送: { en: "Pushing", "zh-CN": "正在推送" },
  生成提交信息: { en: "Generate message", "zh-CN": "生成提交信息" },
  正在生成提交信息: { en: "Generating message", "zh-CN": "正在生成提交信息" },
  "无法生成提交信息，请检查模型或重试。": {
    en: "Failed to generate commit message. Check model configuration and try again.",
    "zh-CN": "无法生成提交信息，请检查模型或重试。",
  },
  "提交信息生成已取消，请重试。": {
    en: "Commit message generation was canceled. Try again.",
    "zh-CN": "提交信息生成已取消，请重试。",
  },
  "模型请求失败，请检查模型配置后重试。": {
    en: "The model request failed. Check the model configuration and try again.",
    "zh-CN": "模型请求失败，请检查模型配置后重试。",
  },
  "模型请求失败（HTTP {status}），请检查模型配置后重试。": {
    en: "The model request failed (HTTP {status}). Check the model configuration and try again.",
    "zh-CN": "模型请求失败（HTTP {status}），请检查模型配置后重试。",
  },
  "模型不支持当前推理参数，请检查模型设置。": {
    en: "The model does not support the current reasoning parameters. Check the model settings.",
    "zh-CN": "模型不支持当前推理参数，请检查模型设置。",
  },
  "模型未返回提交信息，请重试。": {
    en: "The model returned no commit message. Try again.",
    "zh-CN": "模型未返回提交信息，请重试。",
  },
  "提交信息生成未完整结束，已有输入已保留。": {
    en: "Commit message generation did not finish. Your existing input has been preserved.",
    "zh-CN": "提交信息生成未完整结束，已有输入已保留。",
  },
  "提交信息因达到模型输出上限而被截断，已有输入已保留。": {
    en: "The commit message was truncated at the model's output limit. Your existing input has been preserved.",
    "zh-CN": "提交信息因达到模型输出上限而被截断，已有输入已保留。",
  },
  "模型返回的提交标题超过 72 个字符，已有输入已保留。": {
    en: "The generated commit title exceeds 72 characters. Your existing input has been preserved.",
    "zh-CN": "模型返回的提交标题超过 72 个字符，已有输入已保留。",
  },
  "模型返回的提交信息过长，请重试。": {
    en: "The model returned a commit message that is too long. Try again.",
    "zh-CN": "模型返回的提交信息过长，请重试。",
  },
  "模型返回的提交信息格式无效，请重试。": {
    en: "The model returned an invalid commit message format. Try again.",
    "zh-CN": "模型返回的提交信息格式无效，请重试。",
  },
  "未配置可用的模型，请先在设置中添加模型。": {
    en: "No available model configured. Please add a model in settings first.",
    "zh-CN": "未配置可用的模型，请先在设置中添加模型。",
  },
} as const;

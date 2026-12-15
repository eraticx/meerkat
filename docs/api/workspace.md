# 项目、Workspace 与附件

## 项目

```text
GET    /api/projects
POST   /api/projects
PATCH  /api/projects/order
PATCH  /api/projects/:projectId
DELETE /api/projects/:projectId
GET    /api/projects/:projectId/context
```

项目登记保存在 SQLite `project` 表中，类型为 `work`（日常工作）或 `video`（视频创作），按 `sort_order` 展示；完整排序在事务中提交。视频默认画面比例和风格保存在一对一 `video_project` 子表，父子记录在同一事务中创建、更新和导入，接口仍通过 `videoConfig` 返回。Backend 使用 `realpath` 校验并去重项目根目录。删除项目只移除登记和 Meerkat 内部数据，并级联删除视频扩展，不删除用户源码；仍被 Session 引用的项目由服务检查和数据库外键共同限制删除。

日常工作创建请求支持 `{ type: "work", name?, rootPath, additionalRootPaths? }`。Desktop 创建表单必填项目名称，去除首尾空白后最多 30 个 Unicode 码点；旧客户端省略 `name` 时仍取主要目录名。重复登记相同目录返回已有项目并保留原名称；后续调整主要目录或附加目录也保留项目名称。

启动时自动将旧 `meerkat.json.projects` 导入数据库，保留项目 ID、数组顺序、目录、创建时间、归档和视频配置；旧类型 `daily` 转换为 `work`。导入及外键校验成功后才从配置移除旧字段；中断后可重试，不覆盖已导入的同 ID 项目。后续项目修改统一通过 API 写入数据库。

项目 Session 的工具根目录默认是登记的真实项目目录，也可通过 Session 字段 `workDirectory` 绑定同一仓库的已登记工作树；Backend 每次校验目录可用性，不在失效时回退到项目目录。未关联项目的 Session 使用 `<data-root>/default-workspace/<sessionId>`。删除 Session 会清理其普通 Workspace，但保留项目文件、worktree 和 Git 分支。

文件工具限制真实路径、符号链接、文件类型和读取快照。命令在规范化工作目录中运行，并受权限策略、超时和输出大小限制；这些检查不是操作系统级沙箱。

项目的变更查询、文件搜索、文件预览、diff、生成提交信息、提交和推送接口仍位于 `/api/projects/:projectId/...`，均可携带 `?worktreePath=<encoded-absolute-path>` 指向所选工作树，省略时使用项目目录。上下文响应的 `rootPath` 是实际目录。响应契约由 `@meerkat/protocol` 定义。

`GET /api/projects/:projectId/files/preview?path=<encoded-path>` 返回受大小限制的当前 UTF-8 文件内容。目标文件不存在或不是可预览的普通文件时返回 `404 PROJECT_FILE_NOT_FOUND`，与非法路径、不可预览内容等 `INVALID_REQUEST` 区分；回复中记录的历史删除不直接决定当前文件是否存在。Desktop 在该错误下可展示删除文件的原文提示，文件已重新创建时仍正常预览当前内容。

## Git Worktree

```text
GET  /api/projects/:projectId/worktrees
POST /api/projects/:projectId/worktrees
POST /api/projects/:projectId/worktrees/removal-preview
POST /api/projects/:projectId/worktrees/remove
```

列表返回 `{ supported, reason, suggestedPath, worktrees }`。每项包含 canonical `path`、`branch`、`head`、`isMain`、`detached`、`locked`、`prunable` 和 `available`。非 Git、bare 或仓库子目录不开放工作树管理；失效条目保留供诊断。读取列表不会创建目录。

创建仅由用户主动提交 `{ branch, startPoint?, targetPath?, worktreePath? }` 触发。`startPoint` 默认是当前所选工作位置的 `HEAD`，先解析为固定提交再创建新分支；不复制未提交文件、不 fetch、不安装依赖。目标可以是新目录或已有空目录，不能覆盖、与已有工作树相互嵌套或进入核心运行数据。默认目录是 `<data-root>/worktrees/<项目名>-<项目ID前8位>/<分支名>-<随机ID前8位>`，例如 `worktrees/meerkat-6fde06b2/feat-image-dd52e7ed/`。项目名和分支名保留字母、数字、下划线和连字符，其余字符转换为连字符，名称最多保留 48 个字符；只改变目录名称，Git 分支名保持原样。用户自定义目录按所选路径使用，已有工作树不迁移。成功返回 `{ worktree }`。

删除预览接受 `{ path }`，返回 `{ preview: { worktree, blockers, sessions, ignoredPaths, ignoredCount, revision } }`。`sessions` 包含跨项目和归档引用；有引用需先切换目录或删除会话。主工作树、locked、失效、被注册项目保护、有未提交或未跟踪文件、含子模块的条目均阻止删除。忽略文件也将被移除，预览最多列出 20 项文件或目录，`ignoredCount` 表示完整条目数。

删除接受 `{ path, revision, confirmIgnoredFiles? }`。Backend 重新检查状态和引用，状态已变化须重新预览；有忽略文件时必须明确确认。只调用非强制 `git worktree remove`，不递归兜底清理或删除分支。创建、删除、目录绑定与 Git 写操作在应用内协调；外部编辑器和终端不受应用锁控制。目录删除失败不会自动重试。

Desktop 在输入框下方的项目与分支之间显示工作位置菜单，提供本地、新建、已有工作树及管理入口。创建表单默认使用可读目录，输入分支名时同步更新末级目录预览，本次表单的随机短 ID 保持稳定；无需手动选择，点击“创建并使用”时自动建立预览中的目录，完整路径显示在下方。保留“选择目录”作为可选操作，选中目录直接作为目标，输入分支名不会改变自定义路径；取消选择保留原路径，自定义后可点击“使用默认目录”恢复。会话分叉继承当前目录，不自动创建工作树，也不恢复分叉消息时的代码。

## 图片附件

```text
POST   /api/attachments?fileName=<encoded-name>
GET    /api/attachments/:attachmentId/content?sessionId=<session-id>&width=<px>
DELETE /api/attachments/:attachmentId
```

上传正文是原始图片字节，支持 `image/png`、`image/jpeg`、`image/webp` 和 `image/gif`，单个文件最多 5 MiB。Backend 校验媒体类型和文件签名。一个 prompt 最多绑定 10 张图片。

prompt 通过 `attachmentIds` 将上传归入会话。上传先保存在 `uploads/attachments/`，发送前复制到 `sessions/<sessionId>/attachments/<sha256>.blob` 并更新 SQLite `attachment.session_id`；失败后已归档文件继续留在该会话，原 ID 可在同一会话重试。每次上传有独立 ID 和原始显示名称，同内容只在所属目录内去重。工具生成图片直接保存到会话目录。

原生 Pi Entry 保存附件 ID 和元数据清单，调用模型时临时还原 ImageContent。没有 Entry 级引用表、临时持有者或按引用回收；会话内未使用的文件也保留到会话删除。fork 按继承清单复制元数据和文件，保留历史附件 ID，删除原会话不影响副本。

content 接口传 `sessionId` 时读取该会话副本或尚未归档的上传；不传时只读取暂存上传，不回退到其他会话。可选查询参数 `width`（64–2048 整数像素）按需返回等比缩放的列表预览图（GIF、原图不宽于 `width` 或缩放异常时回退原图），省略 `width` 返回完整原图。DELETE 只删除未归档上传；已归档文件随会话目录统一删除。启动清理仅处理超过 24 小时的暂存上传。图片编辑来源仍须出现在当前分支的消息清单中。历史 Base64 图片仍可读取。

## 错误语义

- `INVALID_REQUEST`：路径、排序、图片格式或请求参数无效；
- `PROJECT_NOT_FOUND`：项目不存在；
- `PROJECT_FILE_NOT_FOUND`：当前文件不存在或不是可预览的普通文件，HTTP 状态为 `404`；
- `ATTACHMENT_NOT_FOUND`：附件不存在、不属于目标会话或已离开上传暂存区。

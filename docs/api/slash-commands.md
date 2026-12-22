# 斜杠目录与渐进能力

## 目录接口

```text
GET /api/slash-commands?projectId=<projectId>&worktreePath=<encoded-absolute-path>
```

`projectId` 可省略。指定 `worktreePath` 时必须同时指定项目，Backend 验证其属于同一仓库并从该工作树发现本地 Skill；省略时使用项目目录。响应合并以下声明：

- 内部操作 `/new`、`/compact` 和 `/plan`；
- 已启用 MCP 服务的名称与传输类型；
- 全局及项目 Skill，项目同名 Skill 优先。

目录不启动 MCP 连接，也不返回环境变量、Header、工具 Schema 或 Skill 正文。它是 composer 的展示数据，不是持久化命令队列。Session prompt 契约只接收 `message` 和 `attachmentIds`，不保存自研 `slashCommand` 投影。

`/new` 对应创建 Pi Session；`/compact` 对应 Session compact API。Pi 原生 Skill 命令由其 ResourceLoader 展开。MCP 工具通过下面的渐进发现流程启用。

`/plan` 进入计划模式，沿用当前工具权限。`/plan <需求>` 进入该模式并处理请求。用户可以在聊天中讨论和保存计划，也可以明确要求执行操作或按方案实施。详见[计划模式](planning.md)。

## 消息框中的指令

在草稿开头或空白后输入 `/`，目录就绪且有匹配项时会显示候选。仅输入 `/` 可浏览可用指令，直接回车会发送原文。无匹配时，斜杠片段按普通正文处理。

选中 Skill 或 MCP 指令会将完整调用移到草稿开头，保留余下正文的顺序和换行。带回复引用时，系统会将引用放在正文前，Skill 和 MCP 调用会作为正文发送。

在正文中选中 `/plan`、`/compact` 或 `/new` 会执行对应动作，余下正文留在原草稿。单独使用 `/compact` 时通过发送执行。

## 渐进能力工具

每个 Host 创建时预注册：

- `list_capabilities`：返回允许模型调用的 Skill 和已启用 MCP 的轻量目录；
- `read_skill`：按字符偏移读取 Skill，返回引用资源的基准目录，续页必须携带内容指纹；
- `tool_search`：由 Pi 原生扩展注册，按名称、描述、参数和 namespace 搜索并加载 MCP 工具。

`/mcp:<name>` 在模型运行前通过 Pi 公共注册接口准备所选服务；自动审批模式先确认连接。MCP 工具使用 `deferred` exposure，初始不向模型声明完整 Schema，匹配工具从同次请求的下一次内部模型调用起可用。普通工具搜索首次发现服务也可在同次请求中完成。Pi 负责工具可见性与分支记录，连接在其运行时关闭时释放；不再使用 `search_mcp_tools`、`activate_mcp_tools` 或请求结束后统一重置工具集合。

## MCP 授权命令

`/mcp login` 和 `/mcp logout` 继续使用原生 Pi 命令处理未接管的服务。服务一旦通过设置页完成受管授权，`/mcp login` 会指引用户到「设置 → MCP 服务」检查连接并授权，`/mcp logout` 则只清除该服务的 Backend 本机凭证，不回退到旧 Pi 账号，也不撤销远端授权。

如需清理旧授权，应在服务仍走旧链路时，在 **Meerkat 会话**使用 `/mcp logout`。它使用当前 Meerkat 环境的 `pi/mcp-auth.json`；独立 Pi 默认使用 `~/.pi/agent/mcp-auth.json`，不受设置页授权或删除影响。

## Skill 发现

全局 Skill 位于当前环境数据目录的 `skills/<name>/SKILL.md` 或用户共享的 `~/.agents/skills/<name>/SKILL.md`，项目 Skill 位于 `<project>/.agents/skills/<name>/SKILL.md`。项目定义优先于共享和环境定义。文件必须具有合法 Frontmatter、与目录一致的名称，并保持在对应 Skill 根目录内；越界符号链接、无效文件和不可读文件会被忽略。

Session 初始上下文只包含允许模型调用的 Skill 名称和描述。正文仅在模型调用 `read_skill` 或用户输入 `/skill:<name>` 时加载；Skill 引用的 `references/`、`scripts/` 和 `assets/` 继续通过普通工具按需访问。设置 `disable-model-invocation: true` 的 Skill 不进入模型目录，也不能通过 `read_skill` 加载，但仍保留在斜杠菜单中供用户显式调用。

## 错误

| 状态  | 错误码                  | 含义                   |
| ----- | ----------------------- | ---------------------- |
| `400` | `INVALID_REQUEST`       | 项目范围或目录请求无效 |
| `404` | `PROJECT_NOT_FOUND`     | 项目不存在             |
| `404` | `MCP_SERVER_NOT_FOUND`  | MCP 不存在或未启用     |
| `404` | `SKILL_NOT_FOUND`       | Skill 不存在或格式无效 |
| `502` | `MCP_CONNECTION_FAILED` | MCP 连接或发现失败     |

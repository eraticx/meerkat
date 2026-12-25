# MCP Client

会话 MCP 使用 Pi `1.11.0` 的 `createMcpExtension()` 与 `createToolSearchExtension()`。Backend 的 `src/mcp/pi-extension.ts` 负责把应用配置、权限和 工具执行登记 接到 Pi 公共扩展 API；Pi 负责协议通信、动态工具注册、资源工具、连接恢复和关闭。不导入 Pi 私有模块，不修改私有 registry 或 `agent.state.tools`。

协议协商保持 Pi 默认 `auto` 模式：默认先发 `initialize` 兼容既有服务端，遇到拒绝 `initialize` 的 MCP `2026-07-28` 无状态服务端时由 Pi 自动降级到 `server/discover`（stdio 服务端退出或拒绝时单次重启），Backend 状态观察器同步跟踪 `initialize`、`server/discover` 与 `tools/list`，避免降级期间误报连接失败。

服务配置继续保存在当前 Meerkat 环境的 `meerkat.json`，不读取用户或项目的 `mcp.json`。应用服务 ID 作为 Pi 服务名，显示名称进入 namespace 别名与描述，已有包含空格或中文的显示名称无需改名。工具默认使用 `deferred` exposure，通过原生 `tool_search` 搜索并加载；首次发现的工具可从同次请求的下一次模型调用起使用，Pi 按分支记录已加载工具，不在每次请求结束时统一重置；SDK 重建时，桥接从 Pi 的公开 transcript helper 读取活动分支工具声明，并在对应原生工具完成注册后恢复可见性。

完全访问模式在会话启动时后台连接已启用服务，连接期间通过 Pi 的 pending namespace 机制按需等待脚本引用，不阻塞无关工具或脚本，并同步注入服务展示名作为命名空间别名。自动审批模式在首次搜索、`codemode` 脚本引用对应服务或显式 `/mcp:<name>` 使用时确认连接，再交由 Pi 注册和连接；自动审批模式下显式选择服务时只准备所选服务。MCP 工具调用仍经过 Agent 可见性、Session 权限、进程内审批和 工具执行登记。停用或删除的应用服务不能继续调用；配置变化在 Host idle 后重建运行时。停止请求会中断当前连接等待，Pi 在运行时关闭时清理背景连接。

会话连接由 Pi 按运行时持有，不跨 Session 共享，也不使用原有十分钟空闲关闭策略。设置页汇总已加载 Pi 运行时的非敏感连接状态。Pi 的 MCP 日志仍位于当前环境的 `pi/` 目录，服务发送的日志正文替换为固定提示。原生 `/mcp` 状态和重连命令通过已有 Extension UI bridge 使用，TUI 专用管理界面不在 Desktop 中渲染；授权命令边界见[会话命令](../../api/slash-commands.md#mcp-授权命令)。

`@meerkat/mcp-client` 使用 `@earendil-works/pi-mcp` 提供应用的 transport 工厂与设置页连接诊断。STDIO 只继承安全环境白名单及显式配置；环境变量和 Header 保持字面值，不执行 `!command`。官方 MCP SDK 仅用于其安全环境白名单函数，不承担通信。诊断连接仍由 Backend 按配置指纹复用，并在空闲十分钟后关闭；Pi 客户端负责验证和遍历完整工具目录，stdio 诊断连接同步支持 `2026-07-28` 无状态协议的单次重启回退，无 `tools` 能力的服务端返回空目录。

## HTTP OAuth 与凭证

设置页授权独立于会话。`@meerkat/mcp-client` 复用 Pi MCP 的公开 OAuth API 验证 HTTP 挑战与发现元数据，使用动态客户端注册（DCR）、授权码与 PKCE，以及短时单次的本机回环回调。仅接受 CIMD 或预注册客户端的服务本期不兼容。授权地址仅供用户动作打开系统浏览器；回调码和 PKCE verifier 不持久化，OAuth 原始响应不进入 Session、日志或 Trace。诊断和已接管服务的 Pi `createTransport` 使用同一 Backend 凭证提供器。`stdio`、显式 `Authorization` 和无需 OAuth 的服务保留原行为。

Backend 按环境和稳定服务 ID 保存 Meerkat 自有的版本化记录，绑定服务端点、资源和授权服务器，不保存 Pi SDK 私有状态。原生桌面进程通过私有、经认证的回环通道提供系统凭证存储，不向 WebView 暴露读写凭证的接口。

- **macOS arm64**：本机 Keychain，不启用 iCloud 同步。正式与开发 Keychain 服务名分别为 `com.eraticx.meerkat.mcp-oauth` 和 `com.eraticx.meerkat.dev.mcp-oauth`。
- **Windows x64**：当前用户 DPAPI。密文由原生组件原子替换到 `MeerkatPaths` 定位的 `<dataRoot>/credentials/mcp/<serverId>.bin`，文件限制为当前用户访问。
- **Linux（后续）**：计划通过当前用户的 freedesktop [Secret Service](https://specifications.freedesktop.org/secret-service/latest-single/) 保存秘密值；本期未接入，也不新增安装包或发布任务。

`meerkat.json` 只记录受管授权的非敏感接管或写入意图，不存自动获取的令牌或客户端密钥。凭证库不可用时不覆盖已有持久授权；只有在确认没有受管持久记录时，才允许用户明确选择仅驻 Backend 内存的授权。临时授权随 Backend 退出、重启或清理而结束，不自动转为持久授权。已接管的服务不再使用旧 Pi 授权；未接管的会话继续使用当前 Meerkat 环境的 `pi/mcp-auth.json`，不会读写独立 Pi 默认目录。

刷新和删除按服务串行。停用保留已保存凭证；删除先清除该服务的受管记录和临时授权，再删除配置，清理失败保留配置供重试。不扫描其他服务记录、不撤销远端授权。授权变更退休旧诊断连接，并通过既有 idle 重建机制更新会话运行时，不改变工具审批。详见 [MCP 服务 API](../../api/mcp-servers.md)。

## 工具结果

会话结果使用 Pi MCP 的原生转换：文本截断、图片、资源链接、结构化结果和 `isError` 保持 Pi 语义。业务错误以错误结果返回，保留服务提供的可读正文和详情；连接、协议失败与取消仍通过原生执行失败传播，不自动重试工具副作用。原生 `structuredContent` 是完整 MCP `CallToolResult`（沿用 Pi 对顶层 `_meta` 的省略），工具的输出 schema 描述该结果 envelope，其中的 `structuredContent` 属性对应上游业务 schema。

Meerkat 在 Pi hooks 完成后，将有效结构化结果的独立副本保存在 `details.meerkatMcpResult = { version: 1, result: ... }`，保留同级 `server`、`tool`、`fullOutputPath` 等原生元数据。副本随最终正文进入附件捕获，再以完整 Pi Entry 保存到 SQLite；根结果使用原生 ToolResult，子结果使用不进入模型上下文的 Custom Entry。Pi ToolResultMessage 没有顶层 `structuredContent`，历史读取使用 details 中的副本。缺失结果不制造字段，显式 null、数组和标量保持原值；已丢失的历史结果无法追溯重建。

图片的持久化副本使用附件引用，图片资源的 `blob` 替换为引用时保留 URI 和其他元数据；正常追加和分叉通过已有附件清单恢复所有权。实时程序返回继续符合原生输出 schema，模型可见文本继续遵守 Pi 的截断规则，完整业务结果不进入 Trace 或运行日志。未知副作用不在重启后自动重放。

保留的诊断客户端透传上游输出 schema 和四个布尔 annotations 提示。其程序结果是上游业务 `structuredContent` 本身，区别于会话原生 MCP envelope；缺失值和显式 null 分别保留。无可读正文时使用结构化值生成正文，无正文和结构化值的错误提供简短兜底。诊断 binding 重连时同时核对输入/输出 schema 和 annotations，避免复用变化后的工具定义。annotations 是未验证提示，不直接影响审批。

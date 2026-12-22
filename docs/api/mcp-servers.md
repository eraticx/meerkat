# MCP 服务 API

MCP 配置属于产品控制面，保存在当前环境的数据目录中。原生会话记录不保存连接状态或凭证；已加载工具的声明由 Pi 随工具集合变更写入会话历史。

## 资源接口

```text
GET    /api/mcp-servers
POST   /api/mcp-servers
GET    /api/mcp-servers/:serverId
PATCH  /api/mcp-servers/:serverId
DELETE /api/mcp-servers/:serverId
POST   /api/mcp-servers/:serverId/test
POST   /api/mcp-servers/:serverId/oauth
DELETE /api/mcp-servers/:serverId/oauth
GET    /api/mcp-servers/:serverId/oauth/:attemptId
DELETE /api/mcp-servers/:serverId/oauth/:attemptId
```

支持两种配置：

- `stdio`：`name`、`enabled`、`command`、`args`、`env`；
- `streamable-http`：`name`、`enabled`、`url`、`headers`。

列表响应返回参数数量、环境变量数量或 Header 数量，以及运行时连接状态 `connection`（含 `state`、`toolCount`、可空 `httpStatus` 与脱敏截断后的 `error`）。HTTP 服务另返回 `oauth`，不适用时为 `null`，与 `connection` 独立。只有单项详情接口为显式编辑流程返回完整配置；受管 OAuth 凭证不在服务详情中。列表查询不会发起连接探测。

## 测试连接与 OAuth

`POST /test` 只连接并读取工具目录，不执行 MCP 工具。返回 `{ toolCount }`（正整数）或 `{ oauth }`：已验证需要授权（`required`，含 `reauthorize`）、不支持当前客户端注册方式（`unsupported`），或受管凭证库不可用（`storage-unavailable`，含 `temporaryAllowed`）。普通鉴权、网络或工具目录错误仍返回连接失败。列表的 `oauth` 另外可以是 `idle` 或 `authorized`（含 `mode`）；已授权不代表已连接。

设置页保存已启用的 Streamable HTTP 服务后自动测试该服务，也可手动测试。在没有显式 `Authorization` Header 时，先尝试受管令牌及静默刷新；遇到 `401` 或明确的 `insufficient_scope` 挑战，优先使用 `WWW-Authenticate` 的 `resource_metadata`，没有该提示时探测 `/.well-known/oauth-protected-resource`。只有受保护资源和授权服务器的元数据通过验证才提供授权操作；普通 `401/403` 本身不足以触发授权。

- `POST /oauth` 接收 `{ mode: "persistent" }` 或显式的 `{ mode: "temporary" }`，只接受已启用且通过发现验证的服务。成功返回 `201` 和 `{ attemptId, authorizationUrl }`，授权地址只供发起方打开系统浏览器。
- `GET /oauth/:attemptId` 返回 `waiting`、`saving`、`authorized`、`cancelled`、`expired` 或 `failed`；`failed` 附脱敏 `message`。设置页在收到 `authorized` 后自动重测，不需要打开会话或配置模型。
- `DELETE /oauth/:attemptId` 取消尚未进入保存阶段的尝试，返回 `204`。`DELETE /oauth` 取消未完成的尝试并清除该服务的本机受管授权，返回 `204`；已接管服务不回退到 Pi。

停用保留已保存凭证。`DELETE /api/mcp-servers/:serverId` 先清除该服务受管的本机令牌和客户端注册，再删除配置；无法确认本机凭证已清理时保留配置并返回错误。不清理旧 Pi 凭证，不调用远端撤销接口。

## Session 行为

每个已加载的 `SessionHost` 加载 Pi 原生 MCP 与工具搜索扩展。`list_capabilities` 返回已启用 MCP 的轻量目录；Pi `tool_search` 搜索并加载 `deferred` 工具，匹配 Schema 从同次请求的下一次内部模型调用起可用，首次发现无需重建 Runtime。Pi 按会话分支记录已加载工具，后续请求不统一重置可见集合。

完全访问模式在会话启动时后台连接已启用服务；自动审批模式在首次搜索或显式 `/mcp:<name>` 使用时确认连接。自动审批模式下，显式选择只准备对应服务。应用服务 ID 作为 Pi 名称，显示名称保留为可搜索的描述和 namespace 别名。

配置新增、修改、停用或删除通知已加载 Host，活动操作到达 idle 后重建原生 MCP 运行时；停用或删除的服务在权限检查中立即拒绝。Backend 仅使用 Pi 公共扩展 API，不修改私有字段。

会话连接由 Pi 运行时拥有，关闭会话时一并释放；设置页诊断连接由 Backend 复用并在空闲后关闭。已接管服务的诊断与会话使用同一 Backend 凭证，授权变化后沿用 idle 重建机制；未接管的会话仍使用 Pi 旧链路。工具调用仍经过 Session 权限、审批和持久调用登记。受管令牌和客户端密钥不进入 API 响应或会话事件，详见 [MCP 客户端架构](../architecture/modules/mcp-client.md)。

## 错误

| 状态  | 错误码                          | 含义                               |
| ----- | ------------------------------- | ---------------------------------- |
| `400` | `INVALID_REQUEST`               | 无效配置、ID、授权模式或名称冲突   |
| `404` | `MCP_SERVER_NOT_FOUND`          | 服务不存在或已删除                 |
| `404` | `MCP_OAUTH_ATTEMPT_NOT_FOUND`   | 授权尝试不存在或已被新尝试替换     |
| `409` | `MCP_OAUTH_CONFLICT`            | 当前配置、授权方式或尝试状态不允许 |
| `502` | `MCP_CONNECTION_FAILED`         | 连接、初始化或工具发现失败         |
| `503` | `MCP_OAUTH_STORAGE_UNAVAILABLE` | 凭证库不可用，无法完成当前授权操作 |

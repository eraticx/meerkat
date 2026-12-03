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
```

支持两种配置：

- `stdio`：`name`、`enabled`、`command`、`args`、`env`；
- `streamable-http`：`name`、`enabled`、`url`、`headers`。

列表响应只返回脱敏后的参数数量、环境变量数量或 Header 数量，以及运行时连接状态 `connection`（含 `state`、`toolCount`、可空 `httpStatus` 与脱敏截断后的 `error`）。只有单项详情接口为显式编辑流程返回完整配置。测试接口按需连接并返回 `toolCount`，连接失败时返回脱敏后的原因与 HTTP 状态码（如有），不把原始凭证、stderr、环境变量或 Header 写入公共响应。

## Session 行为

每个已加载的 `SessionHost` 加载 Pi 原生 MCP 与工具搜索扩展。`list_capabilities` 返回已启用 MCP 的轻量目录；Pi `tool_search` 搜索并加载 `deferred` 工具，匹配 Schema 从同次请求的下一次内部模型调用起可用，首次发现无需重建 Runtime。Pi 按会话分支记录已加载工具，后续请求不统一重置可见集合。

完全访问模式在会话启动时后台连接已启用服务；自动审批模式在首次搜索或显式 `/mcp:<name>` 使用时确认连接。自动审批模式下，显式选择只准备对应服务。应用服务 ID 作为 Pi 名称，显示名称保留为可搜索的描述和 namespace 别名。

配置新增、修改、停用或删除通知已加载 Host，活动操作到达 idle 后重建原生 MCP 运行时；停用或删除的服务在权限检查中立即拒绝。Backend 仅使用 Pi 公共扩展 API，不修改私有字段。

会话连接由 Pi 运行时拥有，关闭会话时一并释放；设置页连接诊断使用 Pi 底层客户端，其诊断连接由 Backend 复用并在空闲后关闭。工具调用仍经过 Session 权限、审批和持久调用登记。列表连接状态汇总活跃 Pi 运行时，工具数量不再限制为 200。OAuth 凭证写入当前环境的 `pi/mcp-auth.json`，不进入 API 响应或会话事件。

## 错误

| 状态  | 错误码                  | 含义                       |
| ----- | ----------------------- | -------------------------- |
| `400` | `INVALID_REQUEST`       | 配置、ID 或名称冲突无效    |
| `404` | `MCP_SERVER_NOT_FOUND`  | 服务不存在或已删除         |
| `502` | `MCP_CONNECTION_FAILED` | 连接、初始化或工具发现失败 |

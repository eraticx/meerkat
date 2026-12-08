# Session 权限

权限模式是 SQLite 控制数据，不属于 Pi Session 内容：

| 模式           | 工作区文件 | 低风险命令 | 其他外部操作 |
| -------------- | ---------- | ---------- | ------------ |
| `auto-approve` | 自动       | 自动       | 请求确认     |
| `full-access`  | 自动       | 自动       | 自动         |

路径、符号链接、文件类型、读取快照、命令参数、超时和输出上限等执行边界始终生效。`full-access` 只跳过人工确认，不提供操作系统沙箱。

## 本地只读命令

文件片段优先使用原生 `read` 的 `offset/limit`，搜索和计数使用 `grep`，目录发现使用 `find/ls`。Shell 命令通过 `cwd` 指定工作目录；相对参数以实际执行目录解析，工作区根目录只作为访问边界。

`read` 的起始行 `offset` 从 1 开始。超出文本末尾时，复用本次已读取的数据，从第 1 行返回文件内容，不受该次 `limit` 参数影响，也不重新读取文件。仍应用原有输出上限（2,000 行或 50 KiB）；只有受输出上限影响时才说明截断。文件不存在、权限不足等错误仍按失败处理。

POSIX Shell 兼容单个静态 `cd <目录> && <简单命令>`（也支持 `cd -- <目录>`）：审批和执行均将该目录解析为实际 `cwd`，执行剩余命令。含多次目录切换、额外命令、管道或其他连接符的 `cd` 组合仍需确认；Windows 不进行此转换。

`sed` 仅自动放行 POSIX Shell 下的 `sed -n '数字[,数字]p' 文件...`，例如 `sed -n '100,200p' src/main.ts`。文件必须处于工作区内且不是敏感路径；额外选项、脚本、写入或执行程序等用法继续走审批或已有显式授权。不会将整个 `sed` 命令加入白名单。

目录和参数路径在执行前重新校验，符号链接指向工作区外或敏感文件时不能自动放行。审批原因只描述未识别的命令类别或边界，不包含完整命令、参数或私有路径。

## 修改 Session 权限

```http
PATCH /api/sessions/:sessionId
Content-Type: application/json

{ "permissionMode": "auto-approve" }
```

权限只能在 Session idle 时修改；冲突返回 `SESSION_BUSY`。修改成功后旧 Host 被卸载，下一次访问按新策略创建 Runtime。当前或历史 Pi Event 不增加权限字段。

## 工具审批

Pi Extension `tool_call` Hook 产生三种决定：allow、deny、ask。ask 使用 Pi Extension UI `confirm` 请求，通过 Session SSE 的 `extension_ui` frame 发送：

```http
POST /api/sessions/:sessionId/ui/:requestId/respond
Content-Type: application/json

{ "confirmed": true }
```

也可以提交 `{ "confirmed": false }` 或 `{ "cancelled": true }`。同一 Host 的并行审批按到达顺序展示。审批只存在于当前 Backend 进程内；abort、Host 替换或 Backend 重启会取消当前及排队请求，旧 response 返回 `SESSION_UI_REQUEST_EXPIRED`。

## 全局命令前缀

```text
GET    /api/command-permissions
POST   /api/command-permissions
PATCH  /api/command-permissions/:ruleId
DELETE /api/command-permissions/:ruleId
```

规则保存经过解析的简单命令 token 前缀，复杂 Shell 语法不能登记。它们是持久化策略，不是某次工具调用的审批记录。

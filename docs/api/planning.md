# 计划模式

`/plan` 进入当前会话分支的计划模式，不触发模型。`/plan <需求>` 进入该模式并处理请求。空白聊天可先选择计划模式，再通过 `POST /api/sessions` 的可选 `mode: "plan"` 创建会话。默认模式为 `normal`。

计划模式持续到用户显式退出或从计划卡片启动实施。输入栏显示当前模式，点击退出按钮切回普通模式。运行期间不接受模式切换，`steer` / `follow-up` 中的 `/plan` 返回 `409 SESSION_BUSY`。

## 输出与讨论

模型默认先调查现状，通过普通 Assistant 回复讨论需求和方案，使用现有聊天流式展示、消息历史和 Markdown 渲染。形成可实施的实质方案且计划工具可用时，模型会将方案保存为当前会话的 Markdown 计划。

局部改动使用短方案；需要设计时先说明现状、边界与关键取舍，不提前安排依赖未定决策的步骤。图不是固定栏目，按需要评审的问题选用，例如用架构图说明职责边界、用时序图说明异步事件先后。计划预览支持正文中的 `mermaid` 代码块。

用户在聊天中明确要求执行操作或按方案实施时，模型按请求的范围和顺序处理，会话保持计划模式。例如「先拉取最新代码，再给我滚动条优化方案」会先按当前权限处理拉取，再依据拉取结果推进方案。

## 模式与工具权限

工作模式与 `permissionMode` 独立。计划模式保留所选 Agent 的工具集合，Bash、MCP 及其他调用沿用自动审批或完全访问规则。`read_plan` / `write_plan` 受当前 Agent 的文件读写能力策略控制，在普通模式和计划模式下均可使用，写入仍保持串行执行与版本校验。

```text
PUT /api/sessions/:sessionId/mode
{ "mode": "plan" | "normal" }
```

成功返回 `204`，不调用模型或自动开始实施。模式切换需要 Session 空闲且没有待处理的 steering / follow-up 消息。

Session 元数据包含 `mode: "normal" | "plan"`，列表直接读取 SQLite 投影。Snapshot 和 state 保留同值的顶层 `mode`。

点击计划卡片的「实施」会调用 `POST /api/sessions/:sessionId/plans/:planId/execute`。接口校验 `expectedRevision`，将会话切换到普通模式，并按保存的计划版本启动 Run。隐藏实施标记与新 Run 一起提交后即返回 `202 RunAcceptance`，回执包括真实 RunHandle。LocalClient 校验接收回执，不自动重发实施请求。

产品快照通过 `planPage` 返回计划元数据首页，顶层 `currentPlanId` 仍表示当前分支选择。`GET /api/sessions/:sessionId/plans?cursor=...` 续读签名游标固定的 Session、水位和分支；不提供游标时读取当前首页。返回 `{ sessionId, atRecordId, leafId, plans, planExecutions, nextCursor }`，水位后的新修订不进入旧分页。空会话尚无事件时 atRecordId 为字符串 "0"，表示第一条记录之前；Header 不占事件水位。每页最多检查 64 个文档候选、64 个首尾修订和 64 个祖先；无效修订直接报错。计划按首次有效记录顺序出现，接受版本按分支读取并由客户端去重；空页仍可能有 nextCursor，不能提前结束。元数据在跨 SQLite/JS 边界前限制为每条 4 KiB；产品文件名最多 255 字符、ISO 时间最多 40 字符，原生记录保持不变。当前选择与图片投影共享必要祖先证明，实施续页从已证明的下一祖先继续，不每页重走完整分支。

读取计划正文按 `(session_id, type, data_id, id)` 的普通索引取得最新有效元数据，再使用与已加载 Host 相同的文件路径、200 KiB 和版本哈希校验，不初始化 Pi、模型或工具。保存和实施继续通过 Host 互斥，同一分支已接受的相同版本返回 `SESSION_PLAN_CONFLICT`。未变化的计划不重复进入 state；省略 planPage 表示保留已加载窗口，新的首页表示替换。Desktop 接收首页后不自动遍历整个目录；历史卡片保留所见保存版本，打开时按 ID 读取最新正文，并将五个元数据字段补入本地有界集合。现代 planPage 会话最多保留 128 条计划元数据及 128 条已确认接受记录，Store 的 planPage 仅保存水位/分支/游标身份，不额外保留首页数组；新的首页替换该窗口，未变化的 state 保留窗口。正文、未保存编辑草稿及已加载历史另有其范围，不计入这两个元数据数量上限。目标实施校验独立于目录续读和 SSE，计划分页不等于整个产品快照预算已完成。

`GET /api/sessions/:sessionId/plans/:planId/execution-status?revision=...&cursor=...` 只读取目标计划版本的分支接受证明，返回 `{ sessionId, planId, revision, atRecordId, leafId, accepted, nextCursor }`。先按通用业务对象索引定位计划，再匹配 JSON revision 和水位；指定版本不存在时可能扫描该计划的多条实施记录，没有候选则立即返回 false。有候选时，每页最多检查 64 个原生祖先，只读取实施 details 的最多 4 KiB 元数据，不读取隐藏指令正文。签名游标固定版本、水位、原分支及下一祖先，不能与目录游标混用；`accepted=false` 且 nextCursor 非空表示还不能确定，必须继续目标证明。查询不创建 Host，也不授予执行许可。

现代客户端点击实施时，已知接受记录直接阻止重复请求；未知版本逐页读取上述目标证明，每次只保留一页。已接受则更新按钮状态并停止，不发 POST；证明未接受后仍由 POST 在 Host 互斥中复核正文版本及接受状态。切换会话、分支、断线或进入其他活动会取消尚在进行的只读校验，迟到结果不开始执行。后端仍可能因校验后发生的竞争返回冲突，实施请求不自动重发。当前接口、迁移和 UI 行为尚未运行验证。

## 恢复

模式变更保存在 `custom.plan.mode` Custom Entry，当前分支的模式同步到 `session.mode`，默认 `normal`。模式变更及实施 Entry 追加成功后立即刷新该投影。计划正文保存在会话 Markdown 文件中，计划元数据通过 Custom Entry 记录。

已加载会话从完整活动分支恢复模式，独立于模型上下文压缩和 Desktop 历史分页；导航、分叉和索引重建时同步 SQLite 投影。升级后的首次启动会按旧会话的实际分支回填模式，之后未变化的会话只读元数据，无需为查询模式恢复 Pi 或解析原生历史。旧会话已有的实施标记按普通模式恢复。每次模型请求补入当前模式指令，覆盖内部 turn、队列消息与续写。

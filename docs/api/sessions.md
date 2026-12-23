# Session API

Session 是唯一会话资源，路径中的 `sessionId` 来自 Pi `SessionManager`。

```text
POST   /api/sessions
GET    /api/sessions
GET    /api/sessions/:sessionId
PATCH  /api/sessions/:sessionId
DELETE /api/sessions/:sessionId

GET    /api/sessions/:sessionId/entries?since=<entryId>&limit=100
GET    /api/sessions/:sessionId/entries/:entryId?offset=0
GET    /api/sessions/overview-events[?afterId=<notificationCursor>]
GET    /api/sessions/runtime-status
GET    /api/sessions/notifications[?afterId=<notificationCursor>]
GET    /api/sessions/:sessionId/history[?before=<cursor>&leafId=<leafId>]
GET    /api/sessions/:sessionId/tree
GET    /api/sessions/:sessionId/events
GET    /api/sessions/:sessionId/runs?cursor=...&limit=20
GET    /api/sessions/:sessionId/runs/:runId
GET    /api/sessions/:sessionId/runs/:runId/entries?afterId=0&limit=20
GET    /api/sessions/:sessionId/runs/:runId/tool-approvals?cursor=...&limit=20
GET    /api/sessions/:sessionId/runs/:runId/draft?cursor=...
POST   /api/sessions/:sessionId/runs/:runId/cancel
GET    /api/sessions/:sessionId/runs/:runId/tool-invocations?parentInvocationId=...&cursor=...&limit=20
GET    /api/sessions/:sessionId/runs/:runId/tool-invocations?view=unfinished&cursor=...&limit=32
GET    /api/sessions/:sessionId/tool-invocations?id=...&id=...
GET    /api/sessions/:sessionId/tool-invocations/:invocationId
POST   /api/sessions/:sessionId/tool-approvals/:approvalId/decision
GET    /api/sessions/:sessionId/runs/:runId/events?afterSeq=0&limit=100
GET    /api/sessions/:sessionId/image-requests/:requestId
GET    /api/sessions/:sessionId/traces?cursor=...
GET    /api/sessions/:sessionId/traces/:traceId?cursor=...
GET    /api/sessions/:sessionId/traces/:traceId/:spanId

POST   /api/sessions/:sessionId/prompt
POST   /api/sessions/:sessionId/replace
POST   /api/sessions/:sessionId/continue
PUT    /api/sessions/:sessionId/mode
POST   /api/sessions/:sessionId/steer
POST   /api/sessions/:sessionId/follow-up
DELETE /api/sessions/:sessionId/queued-messages/:messageId
POST   /api/sessions/:sessionId/abort
POST   /api/sessions/:sessionId/compact
POST   /api/sessions/:sessionId/compact/cancel
POST   /api/sessions/:sessionId/fork
POST   /api/sessions/:sessionId/labels

PUT    /api/sessions/:sessionId/name
PUT    /api/sessions/:sessionId/model
PUT    /api/sessions/:sessionId/thinking-level
POST   /api/sessions/:sessionId/ui/:id/respond
```

`PATCH` 修改 Project、工作树绑定、Agent、permission mode、sort order 和归档状态。name、model、thinking level 与 label 使用 Pi API 追加 Entry。当前分支的 `leafId` 由最后提交的 Pi Entry 推导，经 snapshot/state/history/tree 返回，不包含在 Session 元数据中。会话内不提供独立位置导航；只读 tree 与创建新会话的 fork 保留。

创建、更新及返回的 Session 使用 `workDirectory: string | null`（原 `worktreePath`）：null 使用项目目录或会话独立目录，非空必须是该项目仓库的可用 canonical 工作树根；无项目不能绑定。切换项目而未明确指定新工作树会清空旧绑定。只有空闲且无待处理消息时才能切换目录，加载失败恢复原绑定；原目录失效时允许重新选择。普通重启与 fork 保留绑定，fork 不自动建分支或回滚项目文件。删除、归档 Session 保留工作树，管理 API 详见[Workspace](workspace.md)。

工作模式通过 Pi Entries 表达，当前分支模式同步到 `session.mode`。Session 元数据（包括列表、新建和更新响应）返回 `mode: "normal" | "plan"`，列表读取不加载会话内容；使用 mode API 切换，snapshot/state 保留顶层 `mode` 并与 `session.mode` 一致。计划内容直接作为普通聊天回复输出，详见[计划模式](planning.md)。

新建 Session 统一选择聊天模型。图片结果通过普通对话页面展示。每条请求的图片模型由 `imageRequest` 表达。图片 prompt/replace 通过 `imageRequest` 冻结参数，必须在 intent/User Entry、附件引用和 SQLite 接收事实持久化后返回 `202` 回执；其接受边界不同于普通 prompt。请求状态通过 snapshot/state 的 `imageRequests` 与按 ID 读取接口表达；详见[图片生成与再创作](image-generation.md)。

创建会话时，显式提交的 `thinkingLevel` 优先；省略时使用[模型配置的默认思考等级](model-providers.md#模型配置资源)，未配置则沿用 Pi 的默认行为。通过 `PUT /api/sessions/:sessionId/model` 切换到不同模型时，采用目标模型已配置的默认等级；未配置则仍由 Pi 调整。实际等级由 Pi 校验并保存，可再通过 `PUT /api/sessions/:sessionId/thinking-level` 覆盖。更新模型默认值不会改写已保存的会话等级。

`prompt`、`steer`、`follow-up` 以及 `replace` 在普通对话场景支持携带图片附件发送空 `message`（其中 `prompt`、`steer`、`follow-up` 要求 `message` 与 `attachmentIds` 至少一项非空；`replace` 若清空 `message` 则要求原消息包含保留图片；含 `imageRequest` 的图片生成/替换请求仍要求非空 `message`）。上述接口可选传 `quotedMessage: { body, quotes }`，其中 `body` 是用户总正文，`quotes` 是非空引用数组（每项可为纯文本字符串，或 `{ text, comment? }` 内联批注对象），要求满足 `body` 非空、至少一条引用含非空 `comment` 或消息包含图片附件之一；`message` 仍是发送给模型的完整文本。Backend 在对应 User Entry 追加后写入 `custom.user.quote` Custom Entry（`version: 1`，兼容纯字符串引用），记录目标 Entry ID、原话与引用，仅供 Desktop 展示、编辑、时间轴与摘要使用；不进入模型上下文。没有该标记的旧消息保持原样。

普通 `prompt`、`replace` 和计划实施在原始输入、附件、Run 及事件提交后返回 `202 RunAcceptance`，不等待 Agent settle。回执为 `{ disposition: "accepted" | "queued" | "handled", run: RunHandle | null }`；Handle 包含 `id`、`sessionId` 和接受时的 `status`。`/plan` 等已处理命令返回 handled/null；`steer`、`follow-up` 入队返回 queued，follow-up 不预造 Run，steer 可以带当前活动 Run。接受后的执行结果通过 SSE 和 Entries 表达；HTTP 回执中的状态不能覆盖更新的实时状态。LocalClient 校验接收回执及 Run 的 Session 归属。`compact`、`fork` 和 Entry mutation 等待对应 Pi API 完成；互斥冲突返回 `409`。未知 `entries?since=` 游标返回 `SESSION_ENTRY_CURSOR_INVALID`，客户端应重新读取快照。

会话快照和 `state` 中的 `steering`、`followUp` 按各自的发送顺序返回 `{ id, text }` 数组。队列变化通过 `live.frame.event=queue` 单独发布，两个字段包含完整队列。`id` 是当前进程入队时分配的紧凑 UUID。使用 `DELETE /queued-messages/:messageId` 撤回仍在 Pi 队列中的指定消息。撤回完成或消息已离开队列时均返回 `204`。

编辑重新发送以新路径第一条 Entry 成功入库为切换边界：没有新记录入库时保持原路径；已保存的模型、思考级别、模式或计划选择即使发送失败也继续生效，不恢复旧对话路径。计划实施与图片替换采用同一规则；失败收尾以已提交尾部同步内存和界面，不为一次点击额外追加占位记录。

`entries` 直接读取 SQLite，不创建 Pi Host；按物理追加顺序返回正文页、同一读视图的 `leafId` 和可空 `nextCursor`，并非分支历史。默认每页 100 条，`limit` 范围 1–256；单条正文最多内联 16 KiB，整页原生正文及引用预算 512 KiB。超出内联预算的条目保留身份并返回引用，不因单条过大拒绝整页。存在下一页时将 `nextCursor` 作为下一次的 `since`；游标覆盖所有已选择条目，包括只返回引用的条目。历史分支仍使用 `history` 接口。

`entries/:entryId?offset=0` 按精确 Session/Entry 身份读取原生 JSON，返回 `{ entryId, recordId, offset, byteLength, data, nextOffset }`。`data` 为最多 256 KiB 原始 UTF-8 字节的 Base64，offset/nextOffset 均为字节偏移；nextOffset 为空表示结束。正文不可变，续片核对 recordId、总长度与偏移一致，连续解码 UTF-8 后才解析完整 JSON。LocalClient 的 `getSessionEntry()` 完成续片和最终 Entry 校验；缺失正文返回 `404 SESSION_ENTRY_NOT_FOUND`。此接口不创建 Host，也不扫描消息寻找正文。

快照、物理 Entries、历史页和 Run 正文页共用可选 `entryReferences` 与 `entryOrder`：引用为 `{ sessionId, id, parentId, recordId, byteLength }`，顺序数组覆盖内联及引用的全部 Entry ID。`entries` 仅包含内联的完整 Pi Entry；引用不是 Pi Entry，不能传给模型或写回会话。两字段在完全内联的页中省略。LocalClient 的普通读取方法按引用补齐所选页并返回完整 `entries`；`inspectSessionEntryPage()` 可只校验范围与顺序，供实时客户端独立调度正文读取。

`history` 同样直接读取 SQLite，不创建 Host。`leafId` 固定所读分支，`before` 必须属于该分支；每页约 100 条，保留相邻引用和附件标记，原生正文及引用预算 512 KiB。跨页续写分组读取相关回复的结构投影，结构预算单独为 8 MiB；`leadingContinuation` 只用于展示分组，不提供执行或继续许可。已有有效 Host 时复用其页内图片索引；无 Host 时通过 SQLite 请求身份索引补充同一 `imageRequests` 投影，页窗口包含被引用条目的身份，不为识别图片请求读取大段消息正文。分支归属以当前活动分支为准。客户端按 `(originSessionId, requestId)` 合并窗口；具体请求可通过图片详情接口读取。

已加载 Host 仅在执行、队列、交互、待提交数据、订阅及异步准备借用均为空时释放。当前每 30 秒检查一次，闲置约 5 分钟释放，超出 8 个可释放闲置 Host 时优先释放较早者；这限制的是空闲保留，不限制正在执行或订阅中的会话数量。

## Run、工具调用和审批

Run 和调用查询直接读取 SQLite，不创建 Host。Run 列表覆盖全部分支，按 `(created_at, id)` 倒序；调用列表按同一组合正序。列表默认 20、最大 100 条，返回 `nextCursor`；游标绑定 Session、Run 和父过滤条件。`parentInvocationId` 省略查询全部调用，字面值 `null` 查询根调用，具体 ID 查询直接子调用。列表不附带正文，调用详情按关联事件的 Entry ID 定点读取输入及结果。

`view=unfinished` 仅分页查询 `finished_at IS NULL` 的调用，按内部 ID 正序，默认 32、最大 100 条；cursor 为上一页 nextCursor，响应额外包含同读视图的 latestRecordId。该视图使用未完成调用条件索引，不遍历 Run 的全部历史调用。分页期间调用可以完成，新开始的调用由已订阅事件补齐；调用列表不是执行许可。

会话级 `tool-invocations?id=...` 接收 1–32 个内部调用 ID，返回 `{ toolInvocations, bindings, latestRecordId }`。bindings 为 `{ invocationId, inputEntryId, resultEntryId }`，只定位当前调用的固定输入及最终结果；历史 runId 为空的调用不返回此绑定，仍使用详情接口。元数据和定位均来自同一读视图，不读取正文。任意 ID 不属于该 Session 或不存在时整批返回 `404 TOOL_INVOCATION_NOT_FOUND`。LocalClient 提供 `getSessionToolInvocationSummaries()` 与 `listUnfinishedRunToolInvocations()`，正文继续通过精确分片接口获取。

只需状态时使用 `GET /runs/:runId?view=summary`，仅返回 `{ run }`，不读取正文、审批或草稿；LocalClient 的 getSessionRun 使用该视图。

Run 摘要及取消、终态事件的 `resultCode` 保存稳定业务结果码，如 `USER_CANCELLED`、`MODEL_FAILED`、`BACKEND_RESTARTED`；正常运行及正常完成时为 `null`，显式继续时清空。事件正文统一使用 `resultCode`。

Run 详情返回 `{ run, latestRecordId, latestEventSeq, previews, draft, entries, toolInvocations, approvals }`：状态、水位及各首批数据来自同一 SQLite 读视图。`latestRecordId` 属于该 Run；`previews` 仅为尚未提交的有界尾部，保留原始偏移。后三个列表各带自己的 nextCursor，不默认展开全部数据。正文页按库内记录 ID 正序，默认 20、最大 100 条，原生正文及引用预算 512 KiB；用 nextCursor 作为 `/entries` 的 afterId，不能与会话 Entry-ID 游标混用。审批页按 approval.requested 记录 ID 正序，使用绑定 Session/Run 的不透明游标，从专用条件索引分页，再通过唯一调用关联读取当前审批决定和工具名称；不遍历未审批调用。

`draft` 为空或为当前尚未形成完整消息的响应页，包含 `responseKey`、固定 `latestEventSeq`、最多 100 条/512 KiB 的已提交 `deltas` 和 nextCursor。通过 `/draft?cursor=...` 续页直到 nextCursor 为空，再按 responseKey、内容块及位置与 previews/后续帧归并；不能把单页当作完整草稿。游标绑定 Session、Run、响应和快照上界，后续消息提交或显式继续不改变其原读取范围。响应边界和 Run 原生正文使用独立条件索引，不为了查草稿回放整个 Run 或已完成响应。Desktop 已接续页及位置归并，行为仍待运行验证。

需要完整解码的调用详情按事件及 Entry 身份读取，所选调用正文共享每次 8 MiB 原始 JSON 预算。先读取记录 ID 和 UTF-8 长度，预算允许后每批最多读取 64 条正文；完整大字符串不会在预算判定前进入 JavaScript。超出预算返回 STORAGE_BACKPRESSURE，不返回部分输入或结果。调用元数据批次仍可提供精确输入/结果定位，原生正文通过既有 Entry 引用分片接口读取；历史页继续使用 16 KiB 内联和 512 KiB 正文/引用预算。该详情预算不等于完整 DTO 或产品快照的总内存预算。

指定 Run 取消仍返回本地收尾后的 `{ run }`，终态重复取消直接返回已存事实；不会误取消同一 Session 中已开始的其他 Run。

手动 compact 不创建 Run，通过 `/compact/cancel` 停止，返回 204；仅当前操作仍为手动 compact 时取消，不创建 Host，不取消后续 prompt 或 Run 内自动压缩。Desktop 在没有权威活动 Run 时补充该受限停止动作，避免退回现代 Session 的无条件 abort。

审批决定接收严格对象 `{ "decision": "approve" | "reject" }`，返回 `{ approval }`。相同终态决定幂等返回，不能获得新的执行许可；相反决定、已失效请求或没有活等待对象时返回 `409 TOOL_APPROVAL_CONFLICT`。读取/决定历史审批不会创建 Host、重建 Promise 或恢复执行。跨 Session 的 Run、调用和审批分别返回对应的 `404`。

审批对象的 `resultCode` 表示审批结果的具体情形，如 `BACKEND_RESTARTED`、`RUN_CANCELLED`、`CONTEXT_CHANGED`、`TOOL_CHANGED` 或 `EXECUTION_STOPPED`；等待中及正常人工批准、拒绝时为 `null`。该字段与审批提示理由独立，审批事件正文与查询响应使用同一名称。

审批 UI 使用产品请求 `type=session_tool_approval_request`，保留 `method=confirm`，`id` 为持久审批 ID，并携带 `toolInvocationId`、`title` 和 `message`。Desktop 的确认/取消分别调用 approve/reject；普通扩展确认和问答沿用 `/ui/:id/respond`。普通问答接口仅接受当前可见的非工具审批请求。

Agent 工具策略、命令权限、MCP 或模型提供商配置生效后，Host 主动撤销未分发许可、取消未决审批并保存原因；已批准记录保留原人工决定。权限模式/Agent 关联变化也撤销旧许可。旧运行时不能继续分发，下一次新请求在空闲边界重建。工具注册替换定点撤销该工具的等待；准备、审批决定及分发还会复核当前工具与工作目录授权。

## 全局概览 SSE

`GET /api/sessions/overview-events` 使用 `Accept: text/event-stream`，不需要版本参数或版本响应头。先登记监听，固定通知基线并发送摘要，之后推送变化和通知。各帧使用 SSE 的 `event` 和 JSON `data`，不带 SSE `id`。

- `overview.snapshot`：`{ index, done, notificationCursor, sessions }`，从第 0 批递增，每批最多 100 个会话，按 64 KiB 预算分批。每项为 `{ sessionId, name, isActive, archived }`；忙闲按有效 Host 判断，归档包括项目归档。首批记录通知起点，`done=true` 时整体应用摘要；断线丢弃未完成的摘要。
- `overview.changed`：单个会话的最新摘要。可选 `invalidatedAt` 为新 Run、重开、非成功终态或分支替换的提交 ID，使此前的历史预取失效。`overview.removed` 仅携带 `{ sessionId }`。
- `notifications.page`：`{ notifications, cursor, hasMore }`，每页至多 100 条，按记录 ID 排序。仅包含未归档会话的成功回复和仍有效的待作答提问。无 `afterId` 或水位超前时从当前基线开始；重连传已消费的扫描水位，积压自动续页。该水位独立于会话详情的 `afterId` 和 Run 的 `afterSeq`。

原运行状态和通知查询接口仍可用。读取 `GET /api/sessions/:sessionId/history` 时省略两个分页参数可取得当前分支首页，不加载新的 Host；读取更早内容时传回不透明游标和固定叶节点。

## 持久事件 JSON 分页

对会话 `/events?afterId=0` 或 Run `/runs/:runId/events?afterSeq=0` 显式发送 `Accept: application/json`，返回 `{ events, nextCursor }`。每页默认 100、最大 256 条，并限制事件 data 正文字节为 512 KiB；只返回公开白名单事件，排除 Pi 原生记录和升级内部关联。游标是无损十进制字符串，0 表示从头；会话使用库内记录 ID，Run 使用自己的 seq，不能混用 Pi Entry ID。

## 会话和 Run 详情 SSE

通过 `Accept: text/event-stream` 订阅会话 `/events` 或 Run `/runs/:runId/events`，按需带 `afterId` 或 `afterSeq`。新 Desktop 和 CLI 不传 `protocol`，按响应类型、首帧、事件结构、归属和游标校验，协议错误直接报告。后端容忍旧参数并继续返回跨 Origin 可读的 `X-Meerkat-Runtime-Protocol: runtime-v1`，仅用于兼容旧客户端。

持久流首帧为 `run_snapshot` 或 `session_snapshot`，后者包含 `sessionId`、`activeRun`、`latestRecordId`、活动 Run 的 draft 首页、有界 `previews` 和可选产品 `product: SessionSnapshot`。当前 Backend 始终提供 product；有效 Host 使用已有投影，无 Host 时直接读取 SQLite 历史、计划元数据和页内图片投影，不恢复执行器；必要的活动祖先身份在同一快照中复用。随后发送 `committed`、`preview` 和 `live`；仅 `committed` 带 SSE `id:`，Run 使用 seq，会话使用记录 ID。`live` 保存产品状态、扩展 UI/错误及 Pi 非文本进度，携带关联水位 atRecordId，不推进游标；工具进度包络携带真实 Run、内部调用 ID 和 messageId，指向明确声明 Assistant，不使用 message_update 复制完整正文。原生追加使用 `live.frame.event=entry_reference` 携带精确正文引用，现代流不重复转发完整 message_end 或 tool_execution_end；原生追加在完整序列化之前交给引用发布器。`Last-Event-ID` 或 `afterSeq/afterId` 可以续读；两者同时给出时必须相同。未给游标从首帧快照水位开始追尾，显式 `0` 从头回放。显式游标模式仍发送当前控制快照；客户端不能用早于快照水位的回放事件覆盖较新的当前状态。

会话性能统计通过 `live.frame.event=performance` 独立补发，data 与 `SessionPerformance` 一致，不替换历史或运行状态、不推进持久游标。首个产品快照与后续 state 无需等待统计查询；统计存储失败不阻塞消息交付，省略 performance 的状态保留客户端已有统计。

当前工具 start/update 使用 `live.frame.event=tool_progress`，data 含 type、toolCallId、toolName、可选 parentToolCallId 和 partialResult；包络必须有 runId、toolInvocationId 和 messageId。该帧不携带完整 args，参数由已提交正文补齐。进度预览在序列化前限制为 16 KiB JSON、1,024 个节点和 16 层，超限整段省略；省略时保留已知参数和上次预览，不改变正式结果。图片字节以待完成提示替代。现代流跳过重复完整消息的 turn_end/agent_end，compaction_end 只传状态。

订阅先于快照建立，提交仅唤醒按索引读取数据库；通知按 Session 分组，预览不广播给无关会话的连接。Run 终态不关闭订阅，合格显式继续的事件可接着到达。缓冲区内预览无持久游标，重连可出现与持久文本重叠的范围，须按 responseKey/位置归并。预览队列和一页回放共用每连接 512 帧/8 MiB 上限，持久 SSE 共用进程 64 MiB 预算；慢客户端断开后从游标重新补齐。该流不创建 Host，也不阻止空闲 Host 释放；共享仓储通知覆盖之后新建的 Host。Session 删除后关闭订阅。

LocalClient 提供 `streamRuntimeEvents`、`watchRuntimeEvents` 和 `getSessionRunSnapshot`；watch 只从已交付 committed 帧推进续读位置，首次无游标快照建立基线。持久流原样返回正文引用，CLI follow 可直接输出这些载荷。Desktop 先展示历史与控制快照，固定草稿在后台续完后再按位置合并预览；正文与调用元数据在草稿恢复期间仍独立补齐。首次快照或首批可展示正文到达前显示加载状态，已缓存的会话在重连期间继续展示内容。正文使用独立单请求队列取回，不等待大正文下载才处理实时文本和控制。正文及调用元数据各有最多 512 个待取身份、1 MiB 元数据的队列，同时只保留一个源帧、一个正文结果和一个最多 32 条的调用批次；新快照取消旧代读取，迟到结果不能写入新视图。调用状态按各自读取水位合并，不推进 SSE 游标；读取期间到达的新事件会触发后续补读。重连分页补齐活动 Run 的未完成调用，再按精确绑定及直接父调用恢复输入、结果和层级；历史页中的 Custom 工具正文也通过同一批量接口核对身份。继承自其他 Session 的 Custom 数据不制造本地调用。最终 Assistant 正文到达前保留匹配草稿，未补齐所选正文时暂停复制与历史补页；独立保存历史页首身份，工具正文额外读取不改变补页边界。工具展示、子树及展开状态使用 Session/Assistant/toolCallId 组合键；孤立结果不回溯猜测声明。重连矩阵及以上行为尚未进行 SSE 运行验证。

## 中断续写与停止

`POST /continue` 接收严格对象 `{ "entryId": "..." }`。目标必须是活动分支中最新且具有已持久化文本、Thinking 或结构化 ToolCall 的 `error` Assistant，或尚未产出新 Assistant 的链末续写标记。目标须仍在有效上下文中，且未被用户停止；空失败、`aborted` 和 `length` 不支持续写。

Backend 在互斥范围内重新校验并终结工具批次，然后通过 Pi `sendCustomMessage()` 追加 `display: false` 的 `custom.continuation` Custom Message。其 details 为 `{ version: 1, targetEntryId, rootEntryId, recoveryOfEntryId? }`；指令由 Backend 固定生成，客户端不能指定。每次明确请求最多追加一个标记，不新增 User Entry。

标记与 Run 重开提交成功后，发布其 `entry_appended` 并返回 `202 { continuationEntryId, run }`，其中 run 为同一问答的 Handle。操作继续持有互斥直到模型、工具及停止收尾完成。Session 不存在返回 `404 SESSION_NOT_FOUND`，繁忙返回 `409 SESSION_BUSY`，目标过期或不符合条件返回 `409 SESSION_CONTINUATION_INVALID`。追加未确认或基础设施失败返回 `5xx`。响应丢失或请求失败时刷新 snapshot 确认状态，不能自动重发或强制切为空闲。

续写操作全程关闭当前 Host 的 Pi 会话级自动重试；带 partial 的错误也不自动压缩重试。普通 prompt 保留原有重试策略。两者均先终结失败工具批次：图片按固定输入及真实子结果汇总；普通工具缺失结果时追加带 `details.meerkatRecovery: { version: 1, outcome: "not_started" | "unknown" }` 的终结结果，不自动重放副作用。

`POST /abort` 的成功响应表示 Pi 已 settle，必要的停止决定也已追加成功。停止记录是 `meerkat.response-stop.v1` 普通 Custom Entry，data 为 `{ version: 1, targetEntryId }`，目标来自本次已接受操作内最新 Assistant，或尚无新 Assistant 的续写标记。重复 abort 共享一次处理；空闲或尚未接受输入时不标记此前回复。停止记录不进入模型上下文、不显示、不参与复制。新增停止记录与 Run cancelled 终态同事务提交，随后才发布 `agent_settled` / idle。写入失败返回 `5xx` 并使 Host 失效；HTTP 响应丢失或收尾中断时，以已提交的 cancelling 意图为准，启动恢复补齐同 Run 的必要标记并收口 cancelled，已保存的标记不重复追加。

启动在 HTTP 开放前按活动 Run 和未完成调用索引收口旧 Run、未决审批和活动图片请求；无 Run 的 receiving 留待会话 Host 首次加载时对账，缺少 User 时保存为 not_accepted，不制造问答，保留来源预留。活动图片请求的接收核对与必要未调用结论按请求批量追加到当前尾部，以目标 ID 关联请求，结论先于 Run 终态保存。不恢复等待 Promise 或批准许可；普通中断为 interrupted，持久取消意图为 cancelled。未决审批和工具问答以 BACKEND_RESTARTED 取消，question.cancelled 可携带 reasonCode。模型增量只保留为界面 partial，不合成为正式 Assistant 或工具参数。启动恢复源码已接入，故障与重连行为仍需运行验证。

## 产品快照与状态

GET/snapshot 包含 Session 元数据、当前分支正文页、历史签名游标、运行状态、当前交互、`activeRun` 和 `latestRecordId`。记录水位与正式状态、正文页在同一读视图捕获。活动模型输出通过固定草稿及有界未提交 `previews` 恢复。

持久流的 `live.frame.event=state` 包含产品运行状态与 Session 元数据，不包含 Entries、historyCursor 与 leadingContinuation，也不复制完整流式 Assistant。原生追加通过精确 Entry 引用同步。

有效 Host 的 snapshot/state 通过 `todos` 返回当前完整分支中最新 User 消息之后最近一次成功 `todowrite` 的任务列表，不受消息分页或正文加载进度影响。无成功更新时为 null，成功写入空数组表示清空；失败或无效结果保留前次成功状态，新 User 消息重置为 null。无 Host 的只读快照可省略该字段。Desktop 在运行中展示未全部结束的任务列表，切回会话直接从快照恢复，无需上翻历史。

计划元数据通过可选 planPage 首页和独立的 plans 游标接口续读，currentPlanId 单独同步；普通 state 省略未变化的 planPage，客户端保留已加载计划及接受版本。收到新的首页时替换旧分页范围，不能把不同水位或分支的续页混合。Desktop 不自动续完目录，现代计划元数据及已确认接受记录各最多保留 128 条，查看正文按 ID 读取；实施前单独完成目标版本的有界分支证明。完整字段及限制见[计划模式](planning.md)。

完整 Assistant 的 `message_end` 和根工具的 `tool_execution_end` 从已提交原生 Entry 发布；子工具结束先核对父身份和已保存 Custom 结果，再发送其 canonical 正文。Pi 在持久化前发出的同名结束通知、携带完整消息的 `done/error` 增量及 ToolResult start 不直接转发。文本/思考预览仍即时发送，正式 Entry 紧随提交后的消息结束帧到达。图片状态只覆盖当前窗口和活动请求，客户端按身份合并；重连 snapshot 替换既有窗口。

会话 GET、snapshot 和 state 中的 `performance` 来自保留期内已结束、已关联 Assistant Entry 的成功 `pi.model` Span，合并内存与落盘记录并去重，不受 Trace 步骤分页影响；统计窗口为最近 20 次有效模型调用（按 Span 开始时间），样本不足时按实际数量计算。每次 Assistant 消息提交、对应模型 Span 结束后立即发布状态并异步补发统计，不等待后续工具执行或整次任务结束。`averageFirstTokenMs` 为窗口内有效首段延迟的平均值，首段包含文本、思考、工具名称与参数。`tokensPerSecond` 为同一批有效样本的累计总输出 token / 累计整次调用耗时：使用供应商报告的总输出用量（包含推理 token，不依赖推理用量明细），计时从模型调用开始到 Assistant 消息结束，包含首 token 之前的等待，不含工具执行。总输出用量非正的样本不计入速度；它仍是客户端观察到的近似吞吐，包含预填充与首 token 等待，与上游纯解码速度口径不同。速度样本以 `meerkat.model.output_tokens` 与 Span 开始/结束时间为准；`meerkat.model.output_ms` 仅保留首段输出到消息结束的诊断观测值，不参与样本筛选。旧 Trace 的 `meerkat.model.generation_*` 属于非推理口径，不参与速度统计，只参与首段延迟统计；历史中被 100ms 阈值丢弃的调用没有 `meerkat.model.output_tokens`，不会回溯纳入。两个指标独立筛选，无样本时对应值为 null。采集关闭、队列丢弃、存储不可用和到期清理会影响样本；查询读取行数上限（500 行）只限制扫描与解析成本，不参与统计口径，达到上限时窗口样本可能不足 20 个。

`historyCursor` 非空表示还有更早历史。将这个不透明令牌原样作为 `before`，携带首次快照固定的 `leafId` 请求 history，响应为 `{ entries, leafId, nextCursor, leadingContinuation }`；实时追加不改变分页叶子。令牌由 Backend 签名，绑定 Session、固定叶子、前页边界、下一祖先及已验证的续写展示范围；客户端不得将它与 Entry ID 比较。页首片段属于跨页续写组且组根不在本页时，`leadingContinuation` 为 `{ rootEntryId, markerEntryId }`，否则为 `null`。分页保持约 100 条，不为凑齐回复组扩大窗口。Desktop 使用边界保持稳定组标识；资格判定和复制前补齐必要历史，复制失败时不使用部分内容。

分页固定到请求的分支，未知、篡改、跨 Session 或固定叶子不匹配的游标返回 `SESSION_ENTRY_CURSOR_INVALID` 并回退到新 snapshot。签名密钥由同一业务数据库连接上的仓储共享，Backend 重启后的旧令牌要求刷新快照，不重新解释为 Entry ID。分支切换、重连与明确刷新使用新 snapshot；导航后到达的不兼容旧页不得合并。entries 接口使用物理追加游标语义，不作为历史分页接口。

Trace 列表返回 `{ traces, nextCursor, telemetry }`，每页最多 20 条，初始每条含最多 50 个步骤。Trace 包含 `startTime/endTime`、`active`、全部已观察到的 `spanCount/errorCount/modelCount/toolCount`、可空 `rootSpanId`、`integrity: "unknown"` 和 `nextSpanCursor`。单个 Trace 接口返回 `{ trace }`，按 `nextSpanCursor` 每页继续读取最多 100 个步骤；两种游标均绑定当前会话及对应查询，不能互换。

Span 展示包含 Resource、Scope、Link、Event、丢弃计数、原始计时派生的 `durationMs` 和限长属性。`telemetry` 返回采集开关、存储状态、队列条数/字节、丢弃数及稳定降级原因；存储不可用时仍可返回有界活动视图。`active: false` 或错误数为零不代表业务成功，缺少根记录时不得补造结果。

单个 Span 内容接口按需返回限长、脱敏的 `input`/`output`，按明确 Entry/调用关联从当前会话 SQLite 正文读取，不保存副本。无关联、过期或缺失记录可能没有正文可查。详情见 [Trace 架构](../architecture/tracing.md)。

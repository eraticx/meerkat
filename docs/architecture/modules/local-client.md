# Local Client

`@meerkat/local-client` 是 Desktop 与 CLI 共用的 Backend 客户端，只依赖 `@meerkat/protocol`。

它提供 Session CRUD、Entry/Tree、prompt/steer/follow-up/abort/compact/fork、name/model/thinking/label、Extension UI response、Trace 查询和 SSE 解码。

`getSessionPlanPage()` 返回有界计划元数据页，原样传递 nextCursor，并校验 Session 及重复游标；不自动读完全部目录。当前 Backend 的快照使用 planPage，调用方显式续读。

`getSessionPlanExecutionPage()` 读取单个计划版本的接受证明，校验 Session、计划 ID、版本及重复游标；false 带 nextCursor 时尚未完成证明。调用方显式续读到已接受或末页，并核对固定水位和分支。计划文档读取还核对返回 ID，避免把其他计划正文登记到请求目标；写请求不自动重试。

`getSessionHistory()` 原样传递不透明的历史游标，并保持首次快照的分页叶子；实时追加不更换该叶子。客户端不解析或推测游标格式。

`session-runtime.ts` 提供 Run 列表/快照/指定取消、原生正文页、调用分页/详情、审批摘要页和持久决定，以及 Run seq / Session record ID 的公开事件 JSON 分页。`getRunDraft()` 读取固定响应及水位的草稿页，显式跟随 nextCursor 才取得完整已提交 partial；与预览按位置归并，不作为正式消息或执行许可。查询不创建执行器；审批写请求不自动重试。Desktop 根据 `session_tool_approval_request` 调用持久审批接口，普通问答继续使用 UI response。

`getSessionToolInvocationSummaries()` 按最多 32 个内部调用 ID 批量读取摘要、固定输入/结果 Entry 定位和同读视图水位，校验全部身份及当前调用的绑定完整性，不物化正文。`listUnfinishedRunToolInvocations()` 仅分页读取指定 Run 的未完成调用，按内部 ID 续页；重连与正文读取分离，不能用该列表恢复执行许可。

prompt、replace、steer、follow-up 和计划实施返回 RunAcceptance；continue 和图片回执包含真实 RunHandle。客户端校验回执及 Session 归属，写请求不自动重试。`deleteQueuedSessionMessage()` 使用快照或 `queue` 帧中的消息 ID 逐条撤回。

`runtime-event-stream.ts` 提供 `streamRuntimeEvents()` / `watchRuntimeEvents()`，以 Session 记录 ID 或指定 Run 的 seq 续读；预览、live 和快照不作为已提交事件。初始无游标快照建立基线，重连保留最后已交付的 committed 游标。不传协议选择参数，旧版本响应头仅用于兼容。响应类型、首帧、格式、游标或身份校验失败直接报错。解码器限制 SSE 块大小，并核对契约、SSE ID 与作用域。

`watchSessionOverview()` 按通知 Store 已确认的扫描水位订阅全局概览，检查分批顺序、基线和通知页水位。网络断开按上限退避，格式错误立即报告。`getLatestSessionHistory()` 省略历史翻页参数，按会话内的条目与父节点身份复用正文，从新到旧补齐缺失引用并验证分支和页边界。

`session-entry-reader.ts` 提供精确 `getSessionEntry()`、无 I/O 的 `inspectSessionEntryPage()` 及所选页正文补齐 `resolveSessionEntryPage()`。原生页共享 16 KiB 单条内联阈值及 512 KiB 原生正文/引用预算，大条目保留 entryReferences/entryOrder；读取分片核对 Session/Entry/record、总字节长度、连续偏移和最终父身份。普通 GET、历史及 Run 快照/正文顺序补齐所选引用后返回完整 entries；持久流原样返回引用，调用方可独立调度正文读取。Desktop 使用该能力避免等待正文才消费新 token。完整正文仍需对应内存，分片不是整体已加载历史的硬内存上限。

`shared-entry-read.ts` 在同一 Backend 连接生命周期内按 Session/Entry 合并在途读取，覆盖原生历史、普通详情及图片引用。SDK 同时最多一个原生正文读取任务，最多 64 个未完成任务，每任务最多 64 个等待者，共用 1 MiB 等待元数据预算。首片校验各等待者的 record/长度，不符者单独失败且不解码正文；以后加入者复用已确认身份，完整解析后再分别校验父身份。返回的 canonical Entry 只读共享，不复制整个正文；已完成结果不缓存，后续独立读取仍会重新请求。单个等待者取消立即释放其回调和元数据，仅最后一个取消时终止底层请求；连接配置更换/重置终止旧作用域任务，旧在途退出前仍占读取槽，避免跨 Backend 拼接。取消不影响其他有效等待者，分发后不保留完整 Entry；各调用方的 DTO、已加载历史和完整解析峰值仍需单独预算。

`listSessionTraces()` 返回游标页及观测状态，`getSessionTrace()` 加载更多步骤；DTO 与游标校验统一来自 Protocol，正文仍由独立按需接口从 Pi 读取。

`getImageRequest()` 校验返回请求身份，保留可选 resultReference 而不自动读取完整结果，接收回执查询不会等待大正文。`resolveImageRequestResult()` 显式按精确原生引用补齐 v1 batch，核对物理定位、工具名/调用、来源/请求及计数，使用 Protocol 的纯结果投影恢复卡片；支持 AbortSignal，不把引用中的旧控制状态写回当前会话。

运行中 `invocationReference` 由 `ImageInvocationReader` 补读。读取器绑定父调用的不可变命名空间及固定输入，按引用只补缺失正文，验证固定参数和最终完整计数；仅持有一份解码输入和至多 4 个子项，不持有完整原生 Entry。`project()` 将已读正文应用于最新控制预览，`pendingItems()` 区分已提交但尚未加载的结果，`needsRead()` 包含首次输入读取。调用方串行调用 `read()`，可用 AbortSignal 中止并在每项完成时更新展示；请求或输入变化时丢弃实例，状态和水位变化复用原实例。该读取不恢复执行权限，也不限制单个正文的解析峰值或跨视图总内存。

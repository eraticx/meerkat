# Backend

`apps/backend` 是应用组合根和本地运行数据所有者。它直接托管 Pi SDK，并组装模型、工具、MCP、Workspace、附件、SQLite 与 HTTP/SSE。

| 目录                                  | 职责                                             |
| ------------------------------------- | ------------------------------------------------ |
| `src/session`                         | SessionHost、Registry、Service、恢复、流和 Trace |
| `src/telemetry`                       | OTel SDK、独立观测 Worker、快照、批处理与查询    |
| `src/server`                          | Session 与控制面 HTTP 路由                       |
| `src/storage`                         | 数据根锁、配置、SQLite schema 与存储格式校验     |
| `src/agent`                           | Agent 配置和工具可见性                           |
| `src/workspace`                       | Project workspace 与内置工具依赖                 |
| `src/mcp` / `src/skill` / `src/slash` | 扩展发现和资源生命周期                           |

SessionHost 直接调用 `pi-coding-agent`，包层不提供 Session facade。Backend 通过公开追加方法捕获完整 Pi Entry 并保存到 SQLite，恢复使用内存 SessionManager；正常运行不写 JSONL。Run、调用、审批决定及事件为持久事实，活动 operation 和审批执行许可仅属于当前进程。输入与 Run 同事务接受后返回真实 Handle，排队输入不提前创建 Run。仓储按业务数据库连接共享提交/预览通知，并按 Session 分组；持久 SSE 先订阅再取读视图水位，按 seq/id 从数据库续读，不创建或固定 Host；持久 SSE 共用扇出预算。Run 快照包含正文、调用、审批及固定响应草稿的首批数据，各页有独立游标和读取预算；完整客户端草稿拼接与 Desktop 产品流切换仍在实施，进度见 [Runtime Spec](../session-runtime-storage-spec.md#163-实施进度)。

Host 显式注册并默认激活原生 Codemode，固定 `mode: "on"`、`models: false`，保留普通工具直接调用。QuickJS 和 worker 由 Pi 首次执行脚本时加载。Codemode 与 `tool_search` 的顶层调用顺序执行，脚本内部仍可并行调用允许并发的工具。图片父工具 generate_images 通过 Pi executeTool 串行调用 deferred 的 generate_image，父子分别授权，普通工具调用无需图片创作页面请求。

`SessionOverviewStream` 在读取基线前订阅跨会话提交、删除及忙闲和元数据变化。它只查询会话标题、归档状态和已登记 Host 的忙闲状态；压缩、工作区切换、运行时重建与卸载也会触发重算。后台会话无需详情订阅或新建 Host。成功完成或等待作答会唤醒通知分页，沿用现有归档、问题有效性和水位规则。慢连接合并同一会话的变化，超过 2,048 个待处理会话时断开，客户端重建概览并补读通知。

持久产品快照、图片详情/历史窗口和计划正文读取支持未加载 Host 的会话。`native-queries.ts` 提供结构身份，计划当前选择与图片投影复用必要祖先证明。`plan-page.ts` 为持久传输提供计划元数据首页；每页最多 64 个文档候选、64 个首尾修订和 64 个祖先，异常修订通过签名游标续读。游标固定 Session、水位、叶子及下一祖先，按首次有效记录输出计划，不先构建全部计划再截页。每条元数据在进入 JavaScript 前限制为 4 KiB，完整原生正文不因此修改。普通 state 仅在计划/接受版本投影变化时重发首页，currentPlanId 继续独立同步。图片 cold reader 按请求/调用身份取得事实并复用产品投影；fork 结果在目标 Session 核对消费链及合法 Assistant 尾部。上述读取不恢复执行器或修改导航；写计划、实施及新图片输入仍走 Host 生命周期和互斥。

`plan-execution-status.ts` 只校验目标计划版本是否已在固定分支接受；run_event_data_record_idx 先按 Session/类型/计划定位候选，再过滤正文版本，有候选时每页最多核对 64 个结构祖先，并仅读取最多 4 KiB 的实施详情，不读取隐藏指令正文。目录与目标证明使用带明确查询身份的签名游标，不能互换，均不创建 Host。Desktop 不自动读完整目录，点击实施才完成目标证明；POST 仍在 Host 互斥和正文版本校验后接受，读取结果不是执行许可。

分支历史由 SQLite 读取约 100 条正文窗口；签名游标携带固定叶子、下一锚点和已验证的续写展示范围，正常续页不从固定叶子重走父链。没有续写标记时按 Custom 索引直接跳过分组遍历；跨出证明范围只分析更旧前缀。同一业务数据库连接上的仓储共享签名密钥，重启或令牌失效时客户端刷新快照；游标不提供继续或工具执行权限。

活动 Host 的续写结构分析复用 SessionProjectionIndex 的路径增量，连续追加只处理新增节点，非线性导航时重建。SessionContinuationIndex 保留资格及标记，不保存第二份消息正文；模型转换按标记详情直接定位，续写历史仅沿父链读取目标 Assistant 之后的必要结果，一次归并工具结果。模型输入顺序维护最近有效 Assistant 的调用声明，结果须同 ID、同工具名且未被消费；失败 Assistant、缺少声明及重复的结果不进入模型输入，不使用历史裸调用 ID 黑名单。

`native-entry-page.ts` 共用原生正文页构建：SQL 仅向 JavaScript 返回不超过 16 KiB 的候选正文，512 KiB 页预算外的正文返回精确引用及完整 Entry 顺序。Run/历史/物理追加游标均覆盖只返回引用的条目；产品图片窗口按完整身份集合定位，不为补投影强制读取被引用消息。草稿和公开事件页 data 默认同为 512 KiB。现代 live 追加发送正文引用，完整消息不再重复发送 message_end。SQLite 取片与同步提交的实际成本仍需运行测量。

`native-body-reader.ts` 用于需要完整解码的调用、图片及 Trace 正文：先按作用域和游标选物理 ID/字节长度，8 MiB 预算允许后每批最多 64 条定点取正文，SQL 再复核已准入长度；预算外的正文不进入 JavaScript。调用同批共享正文只解析一次，所选调用输入及结果进入同一批。调用详情和 Trace 读取持有同步读视图。冷态图片导航通过 native.identity 仅读取 id/parentId，实际 Assistant 和结果再按预算读取。getEntry 的完整原生读取保留给执行/恢复；冷态图片窗口的正文已跨选择累计限额；完整 DTO、Trace 页面、结构元数据及加载 Host 的累计成本仍需各自约束。Trace 展示另由 trace-content-preview 在序列化前限制节点、深度及紧凑字节，敏感字段、路径和图片字节先替换；超限整段省略，仅格式化有界副本。SQLite 的长度计算及 BLOB 转换成本仍需测量。

冷态图片的 SqliteImageRequestQueries 在一次读视图中共享累计 8 MiB 原始正文预算，并复用已解析 Entry。接收先以请求索引筛选最新本地状态与每身份首个消费，本地 intent 只读对应尝试，结束按 User 保留首条；fork 结果先按尾部身份和分支确定唯一候选，再读取正文。request-ancestry 为选定 User 集合复用结构证明，结果一次分派到用户/来源/调用索引；最近 Assistant 定位复用前缀，替换 intent 与直接 User 批量关联。以上不新增表或字段，未限制 SQL 分组、继承尝试、旧结果和结构证明的累计数量，超限产品续读及 DTO 总预算仍待完成；实际查询计划与性能尚未运行验证。

SessionStreamHub 将原生追加转交给引用发布器，不编码完整 Entry、message_end 或 tool_execution_end。子结束复核持久完成及父身份，不加载完整结果。客户端依赖 tool.created/input_committed/result_committed 与精确正文引用；调用元数据按最多 32 个内部 ID 批量读取，固定正文定位通过调用事件索引查询。未完成调用按内部 ID 分页，读取不创建 Host 或恢复执行许可。工具进度包络直接取得 messageId 和内部调用 ID。

子调用归属来自 Pi 的 `parentToolCallId`，不拆分不透明调用 ID。Backend 将消息级身份、Run 和父调用 ID 写入 `tool_invocation`，通过调用事件关联原生输入和结果。附件先保存到会话目录，子结果和文件清单在交回脚本前提交，保存失败取消根脚本并封锁 Host；根结果提交后校验整树完成。文件随会话保留与删除，不维护临时持有者。恢复仅读取未完成根的必要子树，不重跑脚本、不制造独立模型子 ToolResult 消息。MCP 继续 deferred 暴露，实际发现或触达服务时确认连接并等待就绪。

现代工具进度在完整 Pi 序列化前发送 `tool_progress`：只携带调用身份及有界预览，不重复 args；预览超过 16 KiB、1,024 节点或 16 层即整段省略，图片数据替换为占位。完整输入和结果由持久关联读取。现代流同时跳过 turn_end/agent_end 的重复消息集合，compaction_end 只转发状态。完整产品快照投影前的整体预算仍待完成，不能由原生页或 SSE 队列预算推断。

当前版本面向重新安装后的新数据目录；启动在数据根锁内初始化配置并直接应用从 `0000_initial` 开始的 Drizzle DDL。旧 JSONL、工具、附件、控制配置和项目登记的数据转换代码已移除。启动失败释放连接和数据根锁，不自动清空已有数据；DDL 维护见 [数据库文档](../../database-schema.md)。

HTTP 开放前按活动 Run 和未完成调用的条件索引处理恢复候选；补结果、停止标记或活动图片请求结论时加载短期内存 Pi，捕获器处理完成即释放，不初始化模型或工具。原生结果必须匹配原 Assistant 的合法尾部分支，失败 Assistant 与根恢复批次一起提交；其他分支的持久叶子在每次正文事务中保留。重启取消未决审批和问答，以 BACKEND_RESTARTED 记录原因。无 Run 的 receiving 留待会话 Host 首次加载时对账，缺少原始输入时收口 not_accepted 并保留来源预留；活动图片 Run 的请求修复与原叶子同批提交，必要未执行结论在工具修复后、Run 终态前保存。0032 移除 Session 图片接收投影、条件索引及原生追加触发器。普通启动不重复扫描历史接收或全部历史事件核对外键，完整校验仅在 Schema 变更和升级核对执行。

Trace 使用独立 OTel 管线与观测库，重启不补造未结束观察，见 [Trace 架构](../tracing.md)。MCP 有效结构化结果以带版本的 `details.meerkatMcpResult` 副本进入历史，图片转为附件引用；子结果长期保存在 Custom Entry，实时输出保持 Pi schema。关闭时停止模型和工具，等待在途回调及已受理持久化收口，关闭 MCP、HTTP 和观测 Worker，然后关闭业务 SQLite 并释放数据根锁。运行日志目录由写入器异步准备。进程退出前，日志排空与句柄关闭共享 200 ms 期限。详见[运行日志架构](../runtime-logging.md)。

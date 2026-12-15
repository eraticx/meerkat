# Session、Run 与工具调用持久化 Spec

状态：实施中，原生会话已接入 SQLite，完整运行时切换尚未完成；进度见第 16.3 节。版本：1；日期：2026-10-30。本文统一规定 SQLite 会话存储、问答 Run、工具调用、审批、图片恢复、事件回放和客户端同步的目标行为。现行 API 与数据库文档仍描述当前实现，实现完成时同步更新。

## 1. 目标与范围

SQLite 成为会话正文和控制事实的唯一持久化来源，替代运行时会话 JSONL；Pi 继续负责模型推理、工具循环、上下文编辑和压缩，使用内存 SessionManager。

本期交付：

- 新增 `run`：一次用户问答一个 Run，ID 直接使用原始输入的 Pi Entry ID。
- 将 `tool_execution` 演进为 `tool_invocation`：覆盖调用发现、实际输入确认、审批、分发、结果提交和整树收尾；event_id 关联原始 Assistant 事件，实际输入和结果通过调用事件关联正文。
- 新增 `tool_approval`：保存人工审批请求及决定，不恢复跨重启执行器。
- 新增 `run_event`：保存完整 Pi Entry 以及公开业务事件；Pi Header 保存到 session.metadata；工具相关事件通过可空 tool_invocation_id 外键归属调用，Run 公开事件使用应用分配的 `seq` 排序和续读。
- 图片批次采用父编排和逐次生成子调用，复用通用调用树及结果存储，不新增图片检查点表；图片工具通过完整参数独立调用。
- 流式文本即时推送页面，默认每 **1,000 ms** 合并落库；定义预览去重、事件回放及重连。
- 保留完整消息树、导航、编辑后新分支、分叉、已有继续资格、附件及计划文件；当前版本面向重新安装后的新数据目录。

本期不增加多进程或分布式调度、后台任务中心、持久化输入队列、通用事件溯源框架、自动重放副作用工具、独立 attempt 表或模型调用业务表。不改变视频工作台中不依赖聊天 Session 的任务调度。

替换范围为会话 JSONL。图片字节、计划 Markdown、项目文件和配置继续使用既有文件存储，Trace 保持独立观测库。运行时不双写 JSONL、不创建影子文件、不在 SQLite 失败后自动回读旧文件继续执行；不读取或转换旧 JSONL。

## 2. 已核对事实与设计依据

### 2.1 Pi 1.10.0 的公开能力

| 能力     | 已核对事实与目标用法                                                                                                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 内存会话 | `SessionManager.inMemory(cwd, options, entries)` 可从外部持有的完整 FileEntry 恢复，不需修改 Pi 私有持久化方法                            |
| 原生身份 | Entry 使用 `id`、`parentId` 构成树；ID 仅在 Session 内检查冲突，通常为短 ID，不能当作全局递增编号                                         |
| 输入接受 | `prompt()` 返回 `Promise<void>`；Run ID 通过实际输入追加成功后的 Entry ID 获得，不存在独立的 Pi Run ID 返回值                             |
| 增量条目 | Pi RPC 原生 `get_entries { since: entryId }` 按物理追加位置返回后续 Entry；entryId 可以用于条目定位，不是全部运行事件的续读序号           |
| 实时事件 | AgentSessionEvent、AgentEvent 和 AssistantMessageEvent 没有通用持久递增 seq；contentIndex 是内容块索引，扩展 turnIndex 是会重置的轮次计数 |
| 工具调用 | 一条 Assistant 消息的 content 可以包含多个 ToolCall，整条消息保存为一个 Entry；每次工具执行的 start/end 事件各自带一个 toolCallId         |
| 增量捕获 | 公开追加方法返回 Entry ID 或 Entry，可用 getEntry(id) 定点读取；getEntryCount() 直接返回条目数，核对数量无需调用 getEntries() 复制全集    |
| 导航     | branch/resetLeaf 只改变内存叶子，不追加 Entry；不能通过最后插入的记录恢复纯导航                                                           |
| 分叉     | 公开内存分叉可处理选中路径、label 和 compaction 引用，并替换会话身份；Backend 必须适配其注册及事务边界                                    |

依据：`@earendil-works/pi-coding-agent@1.10.0` 包内文档（`docs/sdk.md`、`docs/session-format.md`、`docs/json.md`）及项目锁定依赖的公开类型和实现。`run_event.seq` 明确由应用生成。

Pi 同时提供 `ExtensionToolContext.executeTool()`，让工具通过相同校验、Hook 和权限门禁调用另一工具，并在事件中给出 parentToolCallId。Codemode 已使用该能力；图片批次按第 5.6 节复用它，调用父关系取自显式上下文，不通过拆分 ToolCall ID 猜测。

### 2.2 Meerkat 与 Keiko 的差异

设计前 Meerkat 的 SessionService、SessionRegistry、启动对账和列表投影依赖会话文件及文件签名，事件中心只提供不可回放的实时扇出。当前源码已接 SQLite 原生存储与独立持久流；完整产品切换仍在实施，以第 16.3 节及对应源码为准，不再把旧基线描述视为当前实现。

Keiko 当前源码中的 `PiConversationStore`、`SqliteConversationEntries`、`sqlite-agent-store` 和 `stream-event-buffer` 已采用完整 Pi Entry 同库存储、事务提交、按引用读取正文、流式合并及 Run 内 seq。本文仅引用其源码设计，不作为 Meerkat 运行或性能验证的证据。

本方案采用其存储和 seq 思路，但保留 Meerkat 的完整分支与新 Run 编辑语义，不复制覆盖输入并修剪历史、限制独立叶子导航、每 Agent 分库或创建幂等绑定等无对应需求的设计。Pi 生命周期和恢复编排继续仅存在于 `apps/backend`，`@meerkat/tool-execution` 包名不变。

## 3. 实体、身份与不变量

### 3.1 实体职责

| 实体           | 职责                                                   |
| -------------- | ------------------------------------------------------ |
| Session        | 产品归属、设置、完整 Pi 消息树与当前叶子               |
| Run            | 一次用户问答的当前状态，包含推理、工具、交互和必要继续 |
| ToolInvocation | 一次真实工具调用的身份、父关系、控制状态与时间         |
| ToolApproval   | 唯一调用的一次人工审批请求与最终决定                   |
| RunEvent       | 内部 Pi 记录及公开过程事件；存储类型与公开协议分别定义 |
| Trace          | 性能与诊断观察，不决定业务是否执行、完成或可恢复       |

`run`、调用和审批表保存当前控制事实，相关事件与其同事务提交。本期不承诺从事件任意重建所有业务表，更不通过事件回放重执行模型或工具。

一个 ToolInvocation 可以对应多条工具生命周期事件，每条工具事件只属于一个调用，以 run_event.tool_invocation_id 显式关联。原生 Pi 消息正文不填写该外键；一条 Assistant Entry 可以包含多个 ToolCall，其正文可被多条调用事件通过 entryId 共同引用。消息正文与工具事件分别承担内容保存和调用过程记录的职责。

### 3.2 身份约定

| 身份          | 来源及用途                                                                           |
| ------------- | ------------------------------------------------------------------------------------ |
| Session ID    | 创建时分配一次，数据库与 Pi 共用，恢复不重新生成；旧 ID 保留                         |
| Run ID        | 原始 User Entry 或计划实施 Custom Message Entry 的 ID；完整身份为 `(session_id, id)` |
| messageId     | 协议中的原始 Assistant Pi Entry ID；从关联事件提取，子调用继承根消息                 |
| event_id      | 调用表中原始 Assistant 的 run_event.id；数据库内关联，不替代 Pi Entry ID             |
| tool_call_id  | Pi 工具协议 ID；去重必须加 Session 和 messageId，不假设整个 Run 内绝不重复           |
| 调用内部 ID   | Backend 分配；用于事件外键、父关联及审批                                             |
| run_event.id  | SQLite 分配的库内稳定记录 ID，用于正文引用、Pi 记录恢复及会话级续读                  |
| run_event.seq | 应用在事务内分配的 Run 公开事件提交序号，用于 Run 回放和 SSE 续读                    |

Pi Entry ID 和 Run ID 作为非空不透明字符串，不套用应用 compact UUID 格式。SQLite INTEGER 的记录 ID、seq 和游标通过 Protocol 传输十进制字符串，内部使用无损整数读写；游标 0 表示从头读取。

### 3.3 必须成立的不变量

1. Host 互斥和入口活动检查限制同一 Session 的未结束 Run；数据库索引不约束活动 Run 唯一性。无 Run 的 compact、navigate 等操作仍遵守互斥。
2. 一次问答一个 Run，符合资格的显式继续沿用原 Run；旧操作、工具及回调退出后才可受控重开。
3. 完整 Assistant Entry 已提交且 Pi 判定可调度后，才允许其工具进入门禁；partial、error、aborted 或未闭合参数不产生执行许可。
4. 实际输入固定、权限判断、running 和事件持久化全部先于真实执行。running 不能证明远端副作用已发生，也不提供 exactly-once。
5. 调用身份、父链不可变；子调用必须同 Session、Run 和根消息，拒绝循环。
6. 正文、引用、状态、审批、附件清单和相关事件在同库事务提交；提交成功后才发布正式事实或返回相应回执。
7. 即时文本预览是有限例外：不表示已保存，不推进持久游标，不代替结构化参数、结果或终态。
8. 子结果和附件清单原子提交；根完成时间与整树完成事件原子提交，摘要分页不能截断恢复和清理范围。
9. 结果未知不自动重放；查询、重连、恢复和 fork 继承历史本身不产生执行权限。
10. 存储失败使 Host 失效并封锁后续分发；不能把数据库回滚误当作内存 Pi 状态也已回滚。

## 4. Run、队列与分支语义

### 4.1 问答划分

| 操作                                      | Run 行为                                            |
| ----------------------------------------- | --------------------------------------------------- |
| 新问题、`/plan` 输入、聊天图片请求        | 新输入、新 Run                                      |
| 显式 continue                             | 同一 Run，原始输入不变，seq 接续                    |
| 修改问题重新发送                          | 新输入、新分支、新 Run；旧问答留在旧分支            |
| 活动期间 steer                            | 补充当前 Run                                        |
| follow-up                                 | 实际开始消费时创建下一 Run；排队本身不创建          |
| 空闲时 steer                              | 若 Pi 作为新问题开始生成则创建 Run；仅入队不创建    |
| 点击实施计划                              | 新任务、新 Run，ID 来自保存实际正文的计划实施 Entry |
| 模型自动重试、自动压缩                    | 当前 Run 内部过程                                   |
| 手动 compact、navigate、label、设置、删除 | Host 独占操作，不创建问答 Run                       |
| 工具内部调用其他工具                      | 同一 Run，独立子调用及父关系                        |
| 独立视频资产任务                          | 保持项目任务身份，不制造 Session Run                |

HostOperation 是一次内存执行，可以覆盖连续消费的多轮问题；同一个 Run 也可以先后由多个不重叠 HostOperation 执行。`turn_end`、单次 `agent_end`、内部工具批次结束或 Promise resolve 均不能单独证明问答完成。

follow-up 消费前先收口上一 Run，再为新输入创建 Run并在下一次模型分发前提交。尚未消费的队列只承诺当前进程接收，不跨重启恢复；扩展 handled 且没有问答时不创建空 Run。

待发消息以 Pi 入队的消息对象关联 ID、附件及引用。撤回前查验对象仍在队列中，再同步用 Agent 公开方法恢复原队列中其余对象的顺序。Pi 选中的输入已离开待发队列。

### 4.2 显式继续

- 沿用既有资格：最新有效失败 Assistant 或链末续写标记、允许的 partial、未被用户停止且仍在有效上下文中。不得仅因有 interrupted 就放宽 aborted、length、空失败等限制。
- 根据分支和已有 `rootEntryId`、`targetEntryId`、`leadingContinuation` 定位原始问题，更新同 Session 下的同一 Run；续写标记不改变 Run ID。
- 仅合格的 failed/interrupted 可进入 pending。必须等待旧操作、工具、事件处理和持久化回调全部退出，否则返回 busy 或 continuation invalid。
- 清空上次 resultCode 和 finished_at，保留创建时间、首次开始时间、旧消息、调用及审批；追加既有续写标记并发出 run.reopened，seq 不重置。
- 新操作只产生新消息和调用，不重放旧工具、不复用旧批准。异步回调核对其 HostOperation 仍是当前对象，旧回调不能覆盖新操作。

Run 不增加执行段 ID 或 attempt 表；事件已可记录失败、继续和取消的过程。

### 4.3 导航、替换与分叉

- Run 分支归属由原始输入 Entry 的祖先关系决定，不新增 trigger_entry_id、boundary_entry_id、related_run_id 或重复输入 ID。
- 普通消息归属按同分支最近已登记原始输入解析；继续沿用现有续写链，不按时间或文本猜测。
- navigate 只更新活动叶子和投影，不修改历史 Run；活动操作或待消费队列存在时禁止 navigate、replace、fork。
- replace 在目标输入父节点创建新分支，不覆盖旧正文，也不回滚外部文件或副作用。
- fork 通过 Pi 公开内存语义准备选中路径、label 和压缩引用，同事务保存包含 metadata 的新 Session 及 Entries，再按继承清单复制附件文件及元数据；完成后再切换 Host 注册。失败丢弃准备对象，原 Session 历史不受影响。
- 新 Session 内可保留继承的 Entry ID；继承记录 run_id 为空，不复制旧 Run、调用或审批权限。分叉来源通过 session.forked 事件保存来源 Session 和 Entry，不依赖 JSONL 路径。
- 历史未登记 Run 不在读取时补造；显式继续能可靠定位原输入时允许开始登记，created_at 取实际登记时间，并以 run.created 说明本次登记，不能伪造过去执行时间。

## 5. 数据库目标结构

业务表使用单数 snake_case；Drizzle 定义分别为 `runTable`、`runEventTable`、`toolInvocationTable` 和 `toolApprovalTable`。时间使用 INTEGER Unix 毫秒，JSON 使用严格校验的 TEXT 对象。

| 表              | 字段数 | 保存内容                         |
| --------------- | ------ | -------------------------------- |
| run             | 8      | 一次问答的当前状态和时间         |
| run_event       | 11     | 内部 Pi 正文、公开事件及调用归属 |
| tool_invocation | 12     | 调用身份、父关系、状态和时间     |
| tool_approval   | 7      | 人工审批请求和决定               |

### 5.1 Session 调整

- 保留产品归属、Agent、权限、项目、目录、排序、归档和时间字段。
- 移除 session_file、file_size、file_modified_at 及文件唯一索引，不再通过文件存在与否判断会话可用或应删除。
- Session 不保存活动指针；当前位置取同 Session 最后提交的 Pi Entry（entry_id 非空）的正文 ID，无 Entry 时为 null。按 run_event.id 排序，不能使用时间戳或公开事件 seq 代替。
- 图片接收事实保存在原生 Custom Entry 中；尚无 Run 的 receiving 留待会话 Host 首次加载时对账，Session 不保存接收恢复指针。启动候选仅由活动 Run 和未完成调用确定。
- model、thinking_level、mode 继续作为活动分支的可重建投影，在 Entry 提交和操作收尾时同步；列表读取不打开完整 Pi 上下文。
- session.metadata 为非空 TEXT，保存会话原生元数据，内容为完整 Pi SessionHeader JSON（原生 type=session），随 Session 及初始 Entry 在同一事务内创建，保留格式版本、创建时间等原始头信息。写入前校验格式、版本及会话身份；由固定的元数据更新接口保证不可变，不独立追加或覆盖 Header。Session 主键保证每会话一份，不需要 Header 专用索引，也不占事件 ID、seq 或水位。当前工作目录授权以 Session/Workspace 配置为准，恢复时使用当前有效 cwd，不把历史 header.cwd 当作授权。

### 5.2 `run`

| 字段          | 可空 | 语义                                               |
| ------------- | ---- | -------------------------------------------------- |
| `id`          | 否   | 原始输入 Pi Entry ID，与 Session 组成主键          |
| `session_id`  | 否   | Session 外键                                       |
| `status`      | 否   | 第 8 节九种状态                                    |
| `created_at`  | 否   | 首次登记时间                                       |
| `updated_at`  | 否   | 最近控制状态变化时间                               |
| `started_at`  | 是   | 首次开始模型或工具执行时间，继续不重置             |
| `finished_at` | 是   | 最近结束时间，受控继续时清空                       |
| `result_code` | 是   | 当前状态对应的结局码，无特定结局时为空，继续时清空 |

status 表达当前进展，`result_code` 保存对应的结局码，覆盖失败、中断和主动取消等情况。正常运行和正常完成时为空；与对应状态同事务更新。该字段为可空字符串，只保存稳定、可供程序判断的结局标识，不保存自由文本或原始异常，具体诊断按既有事件及观测边界记录。

`result_code` 与协议及事件正文的 `resultCode` 对应，不提供旧字段映射。

约束与索引：

- `PRIMARY KEY(session_id, id)`；身份和创建时间由程序写入契约保持不可变：更新方法仅接受定位条件和可变状态字段，严格拒绝额外字段，固定 SQL 不修改 id、session_id 或 created_at。原始输入可通过 Pi Entry 身份索引定位，不重复保存 input_entry_id。
- `run_session_active_idx(session_id)` 为普通全量索引；同会话活动 Run 的数量由应用层约束。
- `run_session_created_idx(session_id, created_at, id)` 支持稳定分页。
- 类型化写入边界限定状态和时间语义，读取时也复核；finished_at 非空当且仅当 Run 已结束。created_at、首次 started_at 和已记录时间不伪造为性能耗时。
- 新建或显式继续事务校验原始输入记录、Session 和角色；普通问答为 User，计划实施为合法 Custom Message。
- 终态仅允许合格 failed/interrupted 显式受控重开；自动回调和恢复均使用预期状态条件更新。

不保存完整输入、回答、模型配置快照、工具清单、可重建统计或前后 Run 关系。

### 5.3 `run_event`

| 字段                 | 可空 | 语义                                                               |
| -------------------- | ---- | ------------------------------------------------------------------ |
| `id`                 | 否   | INTEGER PRIMARY KEY AUTOINCREMENT，库内稳定记录 ID、追加顺序及水位 |
| `session_id`         | 否   | 全部记录所属 Session                                               |
| `run_id`             | 是   | Run 归属；会话级及继承正文可以为空                                 |
| `tool_invocation_id` | 是   | 工具及审批事件的调用归属，原生 Pi 正文为空                         |
| `seq`                | 是   | 公开 Run 事件的 Run 内正整数序号                                   |
| `type`               | 否   | 登记的内置 custom.*、Pi 原生类别或应用事件类别                     |
| `data_id`            | 是   | 主要业务对象身份的可重建投影；无单一对象时为空                     |
| `entry_id`           | 是   | Pi SessionEntry.id，应用事件为空                                   |
| `parent_entry_id`    | 是   | Pi parentId；根节点及非 Entry 记录为空                             |
| `created_at`         | 否   | 记录时间，不承担唯一排序职责                                       |
| `data_json`          | 否   | 完整 Pi 原生记录或经过类型校验的应用事件正文                       |

`id`、`entry_id`、`data_id` 各自表达记录、Pi Entry、业务对象身份。计划 doc/execute/selection 的 data_id 为计划 ID；图片 intent/reception/end/abandoned 为请求 ID；普通消息、公开事件及其他无单一对象的记录为空。data_id 非唯一，按 Session 和具体类型使用，不作为通用外键。revision 和现有正文 version 保留在 JSON，不新增 data_revision、schema_version 或 target_entry_id。

记录分类及约束：

| 类别                                                | run_id | tool_invocation_id               | seq    | 内容                                     |
| --------------------------------------------------- | ------ | -------------------------------- | ------ | ---------------------------------------- |
| pi.<标准 Entry.type>                                | 可空   | NULL                             | NULL   | 完整原生 Entry                           |
| custom.plan.doc/selection/mode                      | 可空   | NULL                             | NULL   | 计划元数据、选择及模式，原生 custom      |
| custom.plan.execute / custom.continuation           | 可空   | NULL                             | NULL   | 原生 custom_message                      |
| custom.image.request.intent/reception/end/abandoned | 可空   | NULL                             | NULL   | 图片请求及控制事实，原生 custom          |
| 其他已登记 custom.*                                 | 可空   | NULL                             | NULL   | 附件、引用、工具正文、响应停止及文件操作 |
| pi.custom / pi.custom_message                       | 可空   | NULL                             | NULL   | 外部自定义类型，原始名称仅在 JSON 中保存 |
| 工具生命周期及审批事件                              | 必填   | 必填                             | 正整数 | tool._、approval._ 控制事实              |
| 其他 Run 事件及模型增量                             | 必填   | 工具发起的 question.* 可关联调用 | 正整数 | Run、模型及交互事实                      |
| 会话事件                                            | NULL   | NULL                             | NULL   | 设置及 fork 等事实                       |

- 内置 customType 与存储 type 使用同一名称，按点号分层、段内 snake_case，无版本后缀。统一登记定义 Pi 原生类别、严格正文 Schema 和 data_id 提取函数；未知 custom.* 名称、Pi 类别不符或正文无效时拒绝写入。外部 Custom 固定为 pi.custom/pi.custom_message，不拼接原始扩展名称。
- 数据库列使用 snake_case，应用拥有的 JSON 使用 camelCase；Pi 的原生 data/details、parentId 及类别保持协议格式。应用事件已有严格判别联合，Pi Entry 在同一捕获快照上完成原生校验、内置正文校验和元数据提取，再与完整 JSON 同事务追加；投影不接受独立修改。
- `(session_id, run_id)` 延迟复合外键引用 run，tool_invocation_id 延迟外键引用调用。所属 Session/Run 由仓储及写入保护共同校验。正文可被后续上下文引用，不提供单 Run 级联删除，仅允许受控整会话清理。
- 一条 pi.message 保存完整消息，Assistant content 可以包含多个 ToolCall；每条 tool.* 则关联单个调用。原生 Entry 不能携带 seq 或 tool_invocation_id。
- `run_event_run_seq_idx(session_id, run_id, seq)` 保留 seq 非空的条件唯一约束。写入器在同一事务内递增分配 Run 序号，与记录 ID 同序；会话级和原生记录不占 seq。
- `run_event_session_record_idx(session_id, id)` 支持会话续读、恢复和回放。Pi 恢复及最新 Entry 仍筛选 entry_id 非空，原生记录稀疏时会过滤更多无关事件。
- `run_event_run_type_record_idx(session_id, run_id, type, id)` 支持 Run 正文、审批请求和模型边界读取。正文分页按固定登记清单及两种外部 Custom 类别逐类取有界 ID 候选，再合并最终页；水位合并各类型尾部与公开 seq 尾部。不再递归发现任意扩展名称，不遍历模型增量定位正文。
- `run_event_pi_entry_idx(session_id, entry_id)` 是普通全量非唯一索引。appendEntry 在同步写事务内按 Session/Entry 查重，同正文幂等返回、冲突拒绝；父节点必须已存在于同会话，不能自指或逆序。`run_event_pi_parent_idx(session_id, parent_entry_id, id)` 保留 entry_id 非空条件，支持直接子节点查询。
- `run_event_session_type_record_idx(session_id, type, id)` 支持类型目录和无业务 ID 的分页；`run_event_data_record_idx(session_id, type, data_id, id)` 合并原计划文档、计划实施、图片请求三个表达式索引。后者不能替代前者的跨业务对象按 ID 排序。本表为 11 列、8 个显式索引；普通索引也维护 data_id 为空的增量记录，数量减少不保证总写入成本下降。
- 空会话可以没有 run_event 行，latestRecordId 为 null；计划目录与目标实施证明的 atRecordId 使用字符串 "0" 表示第一条记录之前，游标契约允许零水位，实际 Entry ID 仍必须为正数。
- 计划文档按 data_id 读取首次和最新有效修订；实施状态先按 data_id 限定计划，再匹配 JSON revision 和固定水位。指定版本不存在时可能扫描该计划的多条实施记录；候选存在仍需通过每页最多 64 个祖先证明固定分支归属，不能仅凭命中认定已接受。
- 图片替换继续使用新请求 ID 和 JSON replacesUserEntryId，提交时通过 Entry 身份索引校验当前分支最后一条图片消息、原请求参数及分支起点。读取只计算 onCurrentBranch，不反查旧消息被谁替换；移除替换反向查询、对应内存映射、协议字段和专用表达式索引。旧 Pi 分支记录继续保留。
- `run_event_tool_record_idx(tool_invocation_id, session_id, id)` 保留调用非空条件，支持调用历史及外键反向检查。工具正文关联不再使用独立条件唯一索引，查询复用该索引并过滤具体类型。统一立即写事务内按 Session/调用/类型查重，完整正文及 Run 相同时返回原 ID、seq、时间，不追加、不重分配序号或发布；冲突拒绝。查重先于首次正文及阶段校验、seq 分配，运行中的调用允许幂等重试同一已固定输入；首次提交仍受 pending 等规则约束。状态事件允许重复类型。Header 已归属 Session，不再保留事件类型或索引。
- 当前结构由 `0000_initial.sql` 直接建立，不回填或转换历史会话。
- 原生 id、parentId、context_edit targetId、label targetId、compaction firstKeptEntryId、branch_summary fromId 等引用遵循 Pi 语义，允许合法 root 哨兵和压缩自引用；父链不得跨 Session 或形成循环。
- 已提交记录的 ID、归属、type、data_id、Entry 身份、父身份、seq 及正文不可修改。编辑通过新增分支或合法 context_edit Entry 表达，公开事件不重编号。
- 调用输入及结果的 data.entryId 引用同 Session 的 Pi Entry，由现有身份索引定位。统一事务验证 Session/Run、消息级身份、正文角色及 Custom Type；写入保护校验基本归属和正文存在。其他公开正文引用同样校验类型与归属，不能修改原生正文来注入调用字段。

本表同时保存正文与事件，不能套用 Trace 保留期。本期不物理裁剪事件或提供单 Run 物理删除；将来清理 delta 需另定过期游标协议，内部正文和被引用记录不能一并清理。

### 5.4 `tool_invocation`

| 字段                   | 可空 | 语义                                               |
| ---------------------- | ---- | -------------------------------------------------- |
| `id`                   | 否   | Backend 分配的内部主键                             |
| `session_id`           | 否   | Session 外键，旧记录保留独立归属                   |
| `run_id`               | 是   | 当前调用创建入口要求非空                           |
| `event_id`             | 否   | 原始 Assistant 的 run_event.id，子调用继承同一事件 |
| `tool_call_id`         | 否   | Pi 单次工具调用 ID，对应原生 toolCallId            |
| `tool_name`            | 否   | 实际注册工具名                                     |
| `parent_invocation_id` | 是   | 直接父调用内部 ID，根为空                          |
| `status`               | 否   | 第 9 节八种状态                                    |
| `created_at`           | 否   | 完整调用意图登记时间                               |
| `updated_at`           | 否   | 最近状态变化时间                                   |
| `started_at`           | 是   | 首次通过 running 分发门禁的时间                    |
| `finished_at`          | 是   | 子调用自身结果完成时间；根为结果及整树清理完成时间 |

约束与索引：

- `tool_invocation_call_idx(session_id, event_id, tool_call_id)` 唯一；数据库按 Assistant 事件区分调用，缓存、协议事件和结果去重仍使用完整 Pi 消息级身份。
- event_id 延迟外键引用 run_event.id；`tool_invocation_event_idx(event_id)` 支持外键反向检查。`RuntimeRecords` 创建入口保证目标为同 Session/Run 的原始 Assistant pi.message；协议 messageId 从其 entry_id 读取，不在调用表重复持久化。
- `(session_id, run_id)` 复合外键引用 run；父调用外键级联删除，写入边界禁止自指；`RuntimeRecords` 校验父调用属于同 Session、Run 和原始事件，且正在运行、尚未结束，创建服务递归校验祖先。
- 输入及结果通过第 6.2 节的调用事件关联，查询键为 `(session_id, tool_invocation_id, type)`，直接使用普通列索引；run_id 只表示问答归属，不用于猜测具体输入或结果。
- 登记时同事务提交 tool.created，关联原生 Assistant 或子调用输入；仅 pending 阶段可通过一次 tool.input_committed 确认改变后的实际输入。进入审批或分发后固定，重复回调不能改绑。
- 身份字段不可变；调用必须有 Run、tool.created 和可定位的输入正文。
- 新调用有 finished_at 时必须为终态，且有唯一 tool.result_committed 和合法结果正文；仓储在结束事务校验状态、时间和跨记录关系。根已知成败但后代未收齐时，允许 finished_at 为空。
- `tool_invocation_parent_idx(parent_invocation_id, session_id, run_id, created_at, id)` 支持直接子调用、根调用过滤及稳定分页，首列同时支持父外键反向检查和递归子树连接；不先读取所有子调用再排序分页。
- `tool_invocation_unfinished_idx(session_id, id)` 条件索引，仅维护 finished_at 为空的调用，支持启动时扫描未完成子集；已结束子调用通过其未完成根的父链按需读取，不能漏掉整树清理范围。
- `tool_invocation_run_created_idx(session_id, run_id, created_at, id)` 支持 Run 内调用分页；正文关联通过 run_event 的调用事件索引和 Pi Entry 索引查询，禁止无索引全表扫描。

保留 tool_call_id 命名：它标识一次调用，直接对应 Pi 的 toolCallId；tool_name 标识实际注册工具，同一工具被调用多次会产生不同调用身份。id 是应用分配的调用内部主键。tool_call_id 不改为 tool_id，避免被误解为工具定义实体的外键。

通用调用表不保存 tool_version、authorization、checkpoint_json、input_json、result_json、供应商或功能业务字段。工具定义和 Schema 指纹在当前进程比较，调用固定具体工具对象与实际输入；定义变化不能静默换用新执行器。MCP 继续使用现有注册重建边界，不增加插件或凭据快照列。

权限 allow/ask/deny 在分发前实时判断，人工决定在审批表保存；拒绝原因写入工具错误结果。本期不提供所有自动策略决定的独立历史审计。

业务库保留主键、唯一约束、索引及外键，不使用业务 CHECK 或触发器。`RuntimeRecords` 在同步事务内集中执行字段、调用归属、原始 Assistant、父调用及工具正文关联校验；通用 SQL 查询入口拒绝修改语句。事件只追加，调用更新严格限制字段并要求 Run 归属，Run 身份由固定更新契约保护。上层保留正文语义、调用阶段、幂等关联和提交前跨记录校验；立即写事务提交后才发布事实，不通过异步监听维护一致性。直接 SQL 修改不受应用层规则保护。原生正文和公开事件的 JSON 在事务前由对象序列化边界生成，写事务不重复将完整原生正文解析到 JavaScript；创建调用仍在 SQL 中检查原始消息类型和角色，工具关联检查仅提取小型关联事件的 Entry 身份。

### 5.5 `tool_approval`

| 字段                 | 可空 | 语义                                                       |
| -------------------- | ---- | ---------------------------------------------------------- |
| `id`                 | 否   | Backend 分配的公开审批 ID                                  |
| `tool_invocation_id` | 否   | 唯一外键，关联调用，随调用删除                             |
| `status`             | 否   | pending、approved、rejected、cancelled、expired            |
| `requested_at`       | 否   | 请求保存时间                                               |
| `expires_at`         | 是   | 仅原交互明确要求时保存，不增加默认超时                     |
| `resolved_at`        | 是   | 首次决定或终结时间                                         |
| `result_code`        | 是   | 审批结果的具体情形，如 BACKEND_RESTARTED；正常人工决定为空 |

每调用至多一条审批；pending 的 resolved_at 为空，其他状态非空。相同决定重复请求返回原事实，相反决定返回冲突，关联不可改绑。`tool_approval_status_requested_idx(status, requested_at, id)` 支持未决查询。

协议和审批事件正文统一使用 `resultCode`，数据库使用 `result_code`；`resolvedAt` 继续表达审批结束时间。等待中和正常人工批准、拒绝的结果码为空，重启、Run 取消、上下文或工具变化等沿用既有稳定码值。不提供历史审批正文转换或旧字段映射。

审批内容按 tool_invocation_id 关联已固定的输入事件及正文，不重复保存输入。实际输入在审批前固定，审批记录与调用不可改绑；当前 Host 的审批等待对象绑定原 HostOperation、具体工具对象及非敏感权限和工作目录上下文。工具定义及 Schema 的进程内校验沿用第 5.4 节规则，权限和目录授权在分发前复核。

工具注册或 Schema、权限配置、工作目录授权或 Host 生命周期发生变化时，旧审批不能继续提供执行许可：未决审批取消并记录原因；已批准但未分发的保留人工决定，调用按未执行取消收口。首次处理未决审批决定及分发门禁都必须核对当前等待对象及上下文仍有效；相同决定的重复请求仅返回已存事实，不重新产生执行许可。重启保存并终结未决审批，不恢复原 Promise、脚本或授权令牌；仅凭持久化 approved 状态不能恢复执行。本期不提供审批上下文的历史配置快照或跨重启恢复。

### 5.6 图片批次复用调用树

不新增 `image_generation_checkpoint`，也不把 state_json 或 checkpoint_json 加回通用调用表。图片累计结果由父调用的固定输入、真实子调用和已提交子结果重建：

```text
generate_images(count=3)                父调用：冻结输入、串行编排、聚合结果
  ├─ generate_image                    子调用：一次供应商生成请求
  ├─ generate_image                    子调用：一次供应商生成请求
  └─ generate_image                    子调用：一次供应商生成请求
```

父和每个子调用各有一条 tool_invocation，子调用通过 parent_invocation_id 关联父调用；Session、Run 和 event_id 相同。父输入按调用身份从输入关联事件定位，子输入和最终结果使用通用 Custom Entry，父结果使用正常 ToolResult；所有正文均按第 6.2 节关联。调用表共 12 列，不新增图片专用列。

执行规则：

1. generate_images 仅编排，不直接调用供应商。其规范化输入冻结 count、实际 prompt、模型、来源及规格，限定本次有多少个同参数生成项。
2. 每项必须通过 Pi `ctx.executeTool('generate_image', ...)` 发起真实子调用，经过统一登记、校验、权限、running 和结果提交。不得直接执行 HTTP 后补造工具记录，也不直接递归调用裸执行器。
3. 子工具无 count 参数，一次执行只发起一次生成请求，不自动重试；上游返回多图时同一子结果包含全部实际图片。只在实际进入该项时登记子调用，不提前虚构 Pi ToolCall ID。
4. 本期串行且父调用只编排同一类生成子调用。按同 Run 子调用的 tool.created.seq 确定项顺序，不按时间戳或调用 ID 排序；父输入 count 减去已登记项数得到尚未进入的尾部项，不另存批次计划或进度快照。相同参数的多个子调用是独立项，不能按输入内容去重。
5. 一项输出完成后，文件先落盘，再同事务提交子结果 Custom Entry、调用状态、附件清单及事件；提交完成才向父调用返回，才允许展示已保存或开始下一项。文件已写但结果事务未提交仍可能 unknown，不能宣称磁盘图片字节本身已完成业务提交。
6. 父执行中断时，恢复已登记子调用并读取已提交结果，未分发项为 not_started，已分发但无结果的项为 unknown，未登记尾部项为 not_started。只做结果汇总，不重新运行父编排器或发起剩余项。
7. 父提交最终聚合结果后，根整树收尾不删除子调用、结果及会话文件。已完成图片是可追溯结果，无需另存临时累计副本。

Backend 以 Pi 原生 ToolDefinition 适配父工具并透传 ExtensionToolContext，不将 Pi 调度放入可复用包。generate_images 保持模型入口；generate_image 使用可嵌套调用的曝光方式，例如 deferred，不能配置为 hidden（不可达）或 model-only（禁止嵌套调用）。单项工具也可被 Codemode 合法调用，仍受同一权限门禁；模型能否直接发现不决定是否需要授权。

父调用不直接产生供应商副作用，其通过门禁不能替代子调用授权。每项仍复核实际模型、附件及当前权限；父输入固定后，子调用使用相同的非敏感执行规格，不在批次中途重新读取界面默认值。调用对象、输入或权限环境失效时停止，不能静默切换模型。

Pi executeTool 的工具失败以 isError 返回，并不保证抛异常，父工具必须逐项检查结果。子结果持久化失败须沿用 Codemode 的根故障锁存与取消边界，即使通知 Hook 错误被 Pi 捕获，也不能让父继续下一项或报告成功。

该方式增加每批 N 条真实子调用及各自输入结果记录，换取与 Codemode 一致的进度、错误和恢复语义。单次供应商请求内部不再分拆下载或保存步骤为虚假子工具；未提交结果的恢复窗口仍如实保留。

## 6. Pi 存储适配与正文规范

### 6.1 内存 SessionManager 与提交

Backend 会话仓储先从 session.metadata 读取并验证 Header，再按记录 ID 分页读取 run_event 中非空 entry_id 的 Pi Entry，构造内存 SessionManager，并用公开 branch/resetLeaf 定位最后提交的 Pi Entry。Pi 仍负责选择活动路径、压缩和构造模型上下文，不通过直接替换 agent.state.messages 绕过 SessionManager。

完整捕获公开追加方法：message、thinking_level_change、model_change、usage、compaction、custom、session_info、custom_message、context_edit、label 和 branch_summary。按返回的 Entry 或 Entry ID 定点捕获独立副本，使用 getEntryCount() 核对新增数量，处理公开方法内部嵌套追加并按 Entry ID 去重；不得在每次追加时调用 getEntries() 复制历史，禁止依赖 _persist、_appendEntry 等私有入口。数量或捕获范围不一致时封锁 Host，不能静默补扫历史后继续执行。

待提交完整 Entry 使用有界集合。业务事务成功后才移除本批待提交记录；回滚不能清空未确认数据后继续执行。存储失败立即封锁 Host、阻断模型和工具，等待所有回调退出，再从已提交数据库重建。

附件装饰器、输入确认、Pi 捕获及业务提交顺序必须统一装配。图片字节先写不可变文件，持久 Entry 只保存 manifest 和 canonical 引用；正文、附件清单及提交事件同事务确认，当前位置随最新正文自然推进。文件随会话保留和删除，不能宣称文件与 SQLite 原子提交。

branch/resetLeaf 仅用于编辑准备、工具结果修复和内存恢复，不提供独立导航 API。编辑、计划实施及图片替换准备中的设置一旦提交，发送失败也不恢复旧指针；尚无新记录时以数据库尾部恢复原路径。模型与思考设置可独立提交，输入、Run 和附件仍遵守原有事务归属。图片对账的结束或放弃记录直接追加到当前尾部，以目标 ID 关联原请求，不临时切到旧分支。禁止文件导入、newSession 或 fork 在后台绕过宿主受控生命周期。

### 6.2 根与子调用正文及关联

正文仍保存在 run_event 的 Pi Entry 记录中，调用表 event_id 只关联原始 Assistant，实际输入及结果通过调用事件定位。原生根调用保留完整 Assistant 和 ToolResult Entry，不重复复制完整正文。以下 Custom Entry 只补足原生协议无法表达的子调用输入、预处理输入和子结果，不进入模型上下文或普通聊天气泡：

| Custom Type        | 内容                                                                           |
| ------------------ | ------------------------------------------------------------------------------ |
| custom.tool.input  | version、Session、Run、调用内部 ID、messageId、toolCallId 和原始或固定实际输入 |
| custom.tool.result | 同一完整身份及最终归一化 ToolResult，含合法内容块、details、错误及恢复字段     |

关联使用现有调用事件，新增 tool.input_committed 表达实际输入变更。调用内部 ID 取记录的 tool_invocation_id，Protocol 包络对应 toolInvocationId；三个事件的 data 都包含 version、messageId、toolCallId 和 entryId，不再重复保存用于归属的 invocationId。entryId 为正文的 Pi Entry ID，不是 run_event.id。Session、Run 和调用 ID 均取事件包络，并与调用记录核对。

| 关联事件              | entryId 指向                                               | 唯一性与提交时机                                                |
| --------------------- | ---------------------------------------------------------- | --------------------------------------------------------------- |
| tool.created          | 根调用的原生 Assistant Entry，或子调用的输入 Custom Entry  | 每个新调用恰好一条，与调用登记及输入正文同事务提交              |
| tool.input_committed  | 预处理改变后固定实际输入的 Custom Entry                    | 每调用至多一条；仅 pending 且未审批、未分发时提交，之后禁止改绑 |
| tool.result_committed | 根调用的原生 ToolResult Entry，或子调用的结果 Custom Entry | 每调用至多一条，与最终结果、状态及附件清单同事务提交            |

本次图片定位实现不兼容历史会话：本地消费必须关联正式调用，缺失内部调用 ID、调用记录或非空 Run 属于一致性错误；不通过开发阶段的旧结果或扫描消息补齐。新格式 fork 保留原始 Custom 身份，仅继承原生事实，在目标会话内从消费前缀及明确 Assistant 尾部证明输入和结果归属，不复制来源 Run/调用控制，也不需要源会话继续存在。

输入查找优先取 tool.input_committed，没有则取 tool.created。预处理未改变输入时不追加确认事件；进入审批、running 或拒绝等终结边界前，仓储确认原始输入即本次实际输入。尚未确认、未分发就取消的调用保留声明输入，不伪造实际执行参数。预处理改变输入时先保存新 Custom Entry 及关联事件，再执行门禁；不能修改原始 Entry。子结果在交回脚本前提交，不追加独立模型 ToolResult 消息改变 Pi 工具循环。

详情、审批和恢复先以 `(session_id, tool_invocation_id, type)` 命中普通列组成的调用事件索引，再按 `(session_id, entryId)` 命中 Pi Entry 索引。查询调用归属不解析 JSON，第二步只提取命中事件的 entryId 并读取对应正文；不扫描整个 Session 或 Run。根输入还需在原生 Assistant Entry 中按 tool_call_id 提取对应块；同一 Assistant 的多个调用可以关联同一 Entry。根结果按事件定位，读取时核对 toolCallId、工具名和事件携带的消息级身份，原生分支关系在提交时校验；子调用的 Custom Entry 必须匹配调用内部 ID 及根消息身份。不能只按 run_id、裸 toolCallId、相近时间或最后一条消息匹配，也不为详情查询遍历整棵消息树。

例如原生 Assistant Entry entry_a 同时包含 call_1 和 call_2，登记 inv_1、inv_2 后的关联如下。一个调用后续仍可有状态和结果事件，共用其 tool_invocation_id；共享输入正文不表示单条工具事件归属多个调用。

| 记录         | tool_invocation_id | 正文或引用                                  |
| ------------ | ------------------ | ------------------------------------------- |
| pi.message   | NULL               | 原生 entry_a，完整保留两个 ToolCall         |
| tool.created | inv_1              | data.entryId = entry_a，toolCallId = call_1 |
| tool.created | inv_2              | data.entryId = entry_a，toolCallId = call_2 |

正文与关联必须同事务提交，重复提交仅接受同一关联或规范化内容一致的结果。非终态调用尚无结果事件属于正常情况；新调用缺少登记事件、存在关联但正文缺失、归属不符或结果冲突属于一致性错误，不能当作未执行或用空结果掩盖。没有调用及关联事件的孤立正文不获得执行资格。默认启动不导入 run_id 为空的旧调用；旧格式数据处理见第 15.2 节。

### 6.3 热路径与数据范围

状态、审批、调用详情和分页历史按必要字段及索引查询；调用正文按第 6.2 节分两步定位，列表需要正文时按调用 ID 集合批量查询，不逐调用扫描事件。不为单条查询恢复完整 Pi Session，不保存整会话正文缓存。执行、全树操作或特定树投影可以加载完整原生树；SQLite 不自动消除 Pi 活动上下文的内存成本。

完整 Pi 数据指用于上下文、历史、恢复的标准化记录；不得把供应商原始 HTTP/SSE 响应、凭证、授权头、环境快照或图片二进制额外落库。日志和错误不泄露这些内容，公开 DTO 按 Protocol 白名单投影。

### 6.4 最终性能审查约束

冷态图片查找最近 Assistant 时只读取祖先结构并返回 Entry 身份。确认指定工具声明时，先从唯一 Assistant 记录的 content 数组读取目标 ToolCall 的位置、长度和工具名匹配结果，至多取两条检测重复调用 ID；声明缺失、重复或名称不符均拒绝。选中内容块先计入本次图片窗口的累计 8 MiB 正文预算，再按物理记录及内容位置读取并复核长度，解析后仅保留真实声明的身份和参数。同一读视图复用已读调用块，不把周边文本、思考及其他工具正文加载至 JavaScript。SQLite 仍解析原生 JSON 并检查该消息的内容数组，此优化不代表 SQL 成本为常数，也不覆盖全部图片元数据数量及 DTO 总预算。

客户端所有原生 Entry 补读在同一 Backend 连接生命周期内按 Session/Entry 合并在途任务，图片与原生历史共用一次分片读取及原生解码。每个等待者独立核对精确引用，首片检查 record/长度，不符者单独失败；完整解码后核对父身份，返回 canonical Entry 只读共享。SDK 全局最多一个原生正文任务、64 个未完成任务、每任务 64 个等待者及 1 MiB 等待元数据；取消立即移除对应等待者，最后一个取消才中止底层请求。连接更换/重置终止旧作用域，旧在途退出前保留读取槽，不跨 Backend 复用。完成后不缓存正文；顺序发生的重复读取、各自 DTO、已加载历史及完整正文的解析峰值仍有成本，此调度不构成前端总内存上限。

运行中的本地图片批次在公开状态投影中统一返回 invocationReference：包含固定输入、按 tool.created.seq 排序的至多 4 个真实子调用及已提交子结果的精确 Entry 引用，并保留真实状态和图片计数。Backend 只查询调用、正文关联及已定位记录的 SQL 标量，不加载父输入和子结果正文；执行、控制与恢复仍读取完整 canonical 正文。Desktop 在距可见范围 400px 内启动独立读取器，同一父调用和固定输入期间仅保留一份输入及至多 4 个已解码子项，不保留完整原生 Entry；普通状态/水位更新不重挂载或重新读取，新增结果只补缺失正文，新预览不会打断仍需完成的在途读取。已提交但未补齐的子项显示加载结果，已有图片保留；切换请求、输入或离开组件时取消并释放。该读取与最终图片卡片及显式历史动作共享一个在途任务和最多 64 个等待任务。读取验证 Session/Run/消息/调用命名空间、固定参数及完整计数，迟到正文只补展示。此引用是产品 DTO，不是新的检查点或执行事实；正文分片与解码峰值、原生历史通道的顺序重复读取及图片 DTO 总量仍需后续预算和运行验证。

图片已提交的最终结果在产品投影前先读取精确原生引用；单条超过 16 KiB 或本次图片窗口的最终结果正文累计超过 512 KiB 时，返回 resultReference、已提交 phase 和真实 summary，不在 Backend 加载或解码大结果。引用包含 Session/Entry/record、父身份、UTF-8 长度、格式和工具名；v1 batch 复用现有精确正文分片接口，不新增表、字段或快照记录。冷态旧结果和继承结果先读取受限标量身份，再按 User/来源/调用选中结果，未选中正文不进入 JavaScript；同一读视图重复选择复用准入和摘要。计数由已定位记录的 SQL 投影取得，SQL 解析及 json_each 的成本仍需实测。引用存在时 result 为 null、items 为空，表示尚未加载，不能解释为未执行；request 为当前已知参数，最终冻结参数由补读的 canonical 结果确认。文件可用性随实际图片读取确认；此阶段不为被引用结果探测全部附件。该预算只约束最终结果原始正文，不能替代输入、运行中子结果、元数据及产品快照的总预算。

四张表的已确认字段数保持 8/8/12/7，本节补充索引和执行方式。实施审查识别的路径包括：[工具归属解析](../../apps/backend/src/session/tools/tool-call-identity.ts)原先逐调用遍历当前分支；[增量发布](../../apps/backend/src/session/stream/stream-hub.ts)原先取出全部 Entries 后查游标；[恢复对账](../../apps/backend/src/session/host/host-metadata.ts)遍历结果消息并反查祖先；[历史接口](../../apps/backend/src/session/history/sqlite-history.ts)原先先构造完整分支或 Entry 集合再截页。旧的内存 Entries 游标扫描帮助函数已移除。部分路径已替换，实际进度以第 16.3 节为准，不能将本节目标视为全部完成。

热态图片历史按来源及调用身份建立结果索引；同一查询保留首个匹配，失败候选的检查位置随追加推进，不在每次投影中重新筛选全部结果。图片 User 祖先使用共享不可变链，普通消息只继承关联；祖先证明不复制不断增长的 User 集合，冷态与热态复用同一证明逻辑。热态结果索引最多保留 20 个请求，每请求最多保留 256 个查询位置；它们不构成整个 Host 的正文或元数据字节预算。根调用收尾先按主键读取根，已收尾的幂等请求不再次遍历后代；未收尾时在 SQL 内聚合校验整树归属、子调用完成及结果关联，不在 JavaScript 构造整树 DTO，不清理会话文件。校验与完成事实仍在同一事务内，递归校验不能冒称常数成本。

| 路径           | 实施约束                                                                                                                                                                                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工具归属       | 完整 Assistant Entry 捕获时一次解析其 ToolCall 集合，按当前 HostOperation 和消息级身份登记待调度映射；多个 Hook 复用同一映射，子调用直接继承显式父身份。未知身份报错，不能退回 getBranch().filter() 扫描历史。映射只保存当前调度所需身份，终结后释放。                                                           |
| 追加和物理续读 | 提交后直接发布本批捕获的 Entries，不重新调用 getEntries() 找新增记录。entries?since=entryId 先以 Pi Entry 身份索引换取库内记录 id，再复用会话记录索引并筛选 entry_id 非空，执行 id > 游标及 LIMIT；不存在的游标仍返回错误。HostOperation 的新增输入、最后响应及停止目标随追加记录更新，不在每轮创建全集 ID Set。 |
| 混合记录读取   | Pi 恢复从 Session 读取 Header，再读取 entry_id 非空的原生条目；Run 事件按 seq 索引，会话公开事件复用通用会话记录索引，在 SQL 中按业务定义的类型清单筛选后分页。Pi 条目复用会话记录索引并筛选非空 entry_id；不先读全 Session 再过滤，不把所有历史 delta 读入 Pi Session。                                         |
| 正文和分页     | SQL 先按作用域及游标筛选并限制页大小，再读取、解析正文；摘要不 SELECT 全部 data_json，也不为每页计算全量 COUNT。同批调用先去重正文 Entry ID，同一 Assistant 只解析一次并按 ToolCall ID 分派参数；不为每条调用单独重复读取同一正文。分支历史仍沿父链保持语义，不能用物理 id 范围冒充一个分支。                    |
| 恢复和调用树   | 启动先通过活动 Run、未完成调用和 pending 审批索引取得候选；仅为实际需要追加恢复 Entry 的 Session 加载 Pi。子树用父索引和受作用域约束的递归集合查询，批量读取结果及校验完成事实；不为每个子调用重新遍历整棵树，不扫描全部历史 ToolResult。恢复与根收尾仍覆盖所有后代。                                            |
| 序号和快照水位 | 每个写事务从 Run seq 索引尾部读取一次最新值，然后在批次内递增；会话 latestRecordId 从会话记录索引尾部读取。状态、历史页及水位仍取同一读视图；不在每个 chunk 查询 MAX，不为每次快照回放全部事件。                                                                                                                 |
| 页面状态及扇出 | 模型、模式、使用量摘要和当前响应目标按已捕获变更增量维护；分支切换或上下文编辑、压缩等改变有效路径时重算必要投影。流式 chunk 只发布增量，不反复克隆增长中的完整 Assistant 或遍历分支计算摘要。订阅队列同时限制帧数及字节，并设置扇出的实例级字节预算；同一公开帧复用序列化结果。                                 |

列表和历史使用游标续页，不使用随页数增长的 OFFSET。特定树操作、跨分支游标归属校验、压缩和首次 Pi 恢复仍可能遍历必要的祖先或完整原生记录；这些成本限定在明确操作边界，不放到逐工具、逐追加或逐 chunk 的处理路径。完整 Entry 的一次性编解码及活动 Pi 上下文的内存成本也不能由索引消除。

原生正文页与引用共用 512 KiB 载荷预算，单条最多内联 16 KiB；较大正文或页预算不足时返回精确 Session/Entry/record 引用与完整顺序，游标仍覆盖该条目，不因单条过大丢失或拒绝整页。SQL 先确定条数和作用域，仅把符合内联阈值的 JSON 传入 JavaScript；不解析被引用正文。Run 草稿和公开事件页 data 默认预算同为 512 KiB；精确正文接口每次返回最多 256 KiB UTF-8 字节。读取页预算不等于整个产品快照或客户端已加载历史的内存上限；计划元数据、图片投影、工具结束载荷及完整正文编解码仍须核对各自范围。SQLite 的 BLOB length/substr 实际成本需测量，不声称分片消除了整行读取成本。

分支历史续页使用签名不透明令牌，绑定 Session、固定叶子、已返回边界、下一祖先锚点及有界的续写展示证明，不逐页从固定叶子重新验证归属。连续位于同一已验证展示范围的页面复用证明；跨出范围时只分析其更旧前缀，不能重新扫描已越过的较新回复。没有续写标记时通过原生 Custom 条件索引判定，跳过整条分支的分组分析。Backend 重启使内存签名失效，客户端刷新快照；实时追加不能替换保存分页令牌时的固定叶子，也不能将不透明令牌与页首 Entry ID 比较。单个超长回复首次分组仍可能读取必要结构，跨越多个不同展示范围的成本仍需运行测量，不将该实现描述为所有数据形态均为严格常数分页成本。

恢复后的 Host 不再次序列化全部原生记录或逐条进入写事务核对；持久化观察器先于恢复追加和 Pi 初始化安装，仅保存新增 Entries。Trace 内容与输入预览也通过明确 Entry 或调用身份定点读取，同页复用已读正文；缺少历史关联时展示缺失，不按时间搜索消息。计划、图片和附件可用性等产品投影同样遵守增量约束，不能在轻量状态刷新中隐藏全历史遍历或逐文件探测。

附件按 `(session_id, id)` 定位会话文件；没有 Entry 级持有者或引用回收。图片来源可见性复用消息清单的内存索引及当前分支成员索引，不扫描完整历史。审批列表以 approval.requested 条件索引作为分页来源，当前决定通过唯一调用关联读取，避免 Run 包含大量调用但只有少量审批时逐调用检查。

产品投影索引只在 Host 加载时读取一次原生集合；追加由同一捕获边界增量维护，遗漏或身份变化须封锁并重建 Host，不能在正常读取时通过 getEntries().slice() 补扫。Session 投影未变化时跳过更新写入。会话性能统计复用有界汇总，在 Span 提交和保留窗口到期时更新；同一状态帧的多个订阅者共用统计结果，不为每个订阅者重新扫描历史模型 Span。

标题判断复用同一追加索引中的首条物理 User 和数量，不通过角色 JSON 查询、getEntries().find/filter 判断首问。持久流按 Session 分组通知，Run 过滤只检查所属 Session 的本批事件，不让一个会话的每个增量唤醒全部连接。

已加载 Host 的续写资格和有效标记复用活动路径的增量分析，只在非线性导航时重建；模型输入转换不重复复制完整分支或搜索全部标记。失败 Assistant 及工具结果在本次实际模型输入中顺序处理：结果只匹配最近一个有效 Assistant 尚未消费的同 ID、同名声明，缺失声明或重复结果不进入模型输入；不维护跨消息的裸调用 ID 黑名单。续写历史沿标记的父链读取到目标 Assistant 为止，同一批工具结果一次归并，拒绝跨越其他 Assistant 匹配相同调用 ID。前端已提交历史的分组、文件摘要和时间轴摘要独立于流式文本保存，纯文本更新复用已投影历史行及工具树，从持久内容之后的分组状态恢复动态尾部，不重复解析历史或复制全量调用身份集合。历史列表及尾部中未变化的行分别复用，图片卡片使用 User/来源索引；时间轴只将流式摘要发送给已展开预览，轮次位置按注册节点二分定位。当前整段文本、Markdown、动态尾部和已加载历史仍需各自预算，不能仅凭这些复用声称页面处理全部有界。

图片状态在投影前按历史窗口及活动请求选择身份，不解析全部历史后再过滤。工具声明在捕获时建立索引，普通投影不遍历该请求下所有 Assistant 寻找 ToolCall；分支叶子连续前进时只补入新增祖先。历史页和轻量状态的图片窗口按 `(originSessionId, requestId)` 合并，重连快照重建窗口。已加载 Host 可以直接补充页内投影，不为历史分页创建 Host；未加载时也按图片请求和调用索引定点读取，仅为继承结果核对原 Assistant 的合法尾部；不恢复完整 Pi 或 Agent。

只读列表、事件及历史页直接使用仓储，不因浏览历史创建常驻 Host。已加载完整 Pi 的 Host 复用 Registry 既有卸载能力管理存活范围；仅在无执行、待消费队列、交互、待提交数据及订阅时允许释放。懒加载本身不提供内存上限，不能无限保留所有曾打开会话的完整上下文。

实施时按查询逐项核对 WHERE、ORDER BY、LIMIT 和条件索引定义；在获授权的数据库验证中检查 EXPLAIN QUERY PLAN。活动记录子集或受控子树的索引扫描属于必要范围，不以是否出现 SCAN 字样简单判定；不得扫描无关历史或先加载所有正文再分页。新增索引需对应本节具体路径，不为尚无需求的 JSON 属性建立索引。

现代工具 start/update 使用独立 `live.frame.event=tool_progress`，在完整 Pi 序列化之前投影。包络绑定 Run、内部调用和声明 Assistant，正文不携带 args；完整固定输入从已提交的调用事件及原生正文读取。partialResult 最多 16 KiB JSON、1,024 个节点、16 层深度，遍历到上限立即停止，整段省略，不伪造截断后的结构化结果；省略的预览不清除已知输入、上次进度或正式结果。临时图片只发占位提示。现代流也不转发携带完整消息集合的 turn_end/agent_end，compaction_end 仅携带状态，正式正文仍按引用读取。子结束仅复核持久完成与父身份。工具、图片和交互的产品投影整体预算仍需单独约束。

活动图片 Run 的启动探测只读对应请求的最新本地消费身份及调用结果关联；已有正式结果或原生结束结论时，跳过仅为图片收口而恢复整棵 Pi 树。需要工具补结果、停止标记或未执行结论时仍走完整恢复语义，不以性能优化跳过一致性校验。

截至当前源码核对，仍需完成的性能工作如下；均不要求增加四张表的字段：

| 路径           | 已确认的剩余成本                                                                                                                                              | 后续约束                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 产品快照与状态 | 计划已有有界首页且未变化时不重复传输，但图片元数据、当前交互及队列仍无投影前共享预算；旧帧已在编码前检查，现代产品帧的构建和校验仍有成本                      | 继续在投影、解码和序列化前约束整体范围，超出部分明确续读；省略计划与清空集合须区分                                                                |
| 冷态计划       | 目录各范围已按 64 条分批；Desktop 不再自动收集全目录，元数据/接受记录各限 128 条；目标版本实施证明按 64 祖先续读；当前选择仍需必要分支证明                    | 维持签名水位/分支和明确查询身份；测量目录、目标证明和元数据校验成本；编辑草稿及已加载历史仍需另行核算                                             |
| 冷态图片       | 接收及本地尝试已预选，结束事实按 User 取首条，继承结果先按身份消歧；正文跨选择累计 8 MiB，结果/祖先关联复用；继承 intent、旧结果及结构和 SQL 分组仍有数量成本 | 继续限制继承尝试、旧结果、元数据及 DTO 的总量，接通超限产品续读；测量结构证明和请求范围内 SQL 分组成本，不将 8 MiB 原始正文预算描述为整体内存上限 |
| 精确正文读取   | 调用、图片和 Trace 已在取正文前准入，每批 64 条；冷态图片跨选择累计 8 MiB，其他单次选择仍限 8 MiB；超限以失败表达，DTO 及跨投影仍有累计成本                   | 大详情继续完善引用或字段投影，加载 Host 的图片及跨投影共享预算另行实现；执行/恢复正文单独核算，测量 SQL 长度计算及解码开销                        |
| 前端流式展示   | 纯文本已复用历史行、工具树及刻度；当前完整文本、Markdown、动态尾部及已加载历史仍有成本                                                                        | 保持可重入尾部及复制/分组语义，约束已加载范围；验证长续写、长工具组及普通流布局下的节点定位成本                                                   |
| 同步 SQLite    | 按秒合并减少提交次数，但同步 FULL 提交、JSON 表达式索引维护及 BLOB 取片仍占用 Backend 线程；busy_timeout 为 5 秒，锁竞争时同步等待也会阻塞该线程              | 授权验证中测量提交/锁等待耗时、事件循环延迟、WAL 增长及真实查询计划，再决定批次或存储执行方式；不能用 setTimeout 或延长合并间隔宣称写入已异步     |

需要完整解码的调用、图片和 Trace 正文共用 native-body-reader：首查询仅读取已选物理记录 ID 和 UTF-8 长度，单次选择 8 MiB 预算先于完整 JSON 的 JavaScript 分配；每批最多 64 条准入正文，按主键及 Session/类型范围取回，并在 SQL 再核对长度，缺失或变化报一致性错误。旧调用输入与结果共享一批预算，Trace 的歧义引用不读取完整标记。冷态图片祖先导航只读 id/parentId；同次图片详情或历史/快照窗口的全部正文选择共用累计 8 MiB 预算，已读 Entry 在该读视图内复用。接收事实预选最新本地状态和每身份首个消费，本地 intent 仅保留相应尝试，结束按 User 取首条；继承结果先按结构身份消歧，再选择唯一结果并按下述最终结果准入处理。选定用户的祖先证明和最近 Assistant 定位复用结构前缀，结果一次分派到用户/来源/调用映射。超限详情返回错误，调用元数据及 Entry 分片仍提供读取入口；图片最终结果已接通精确引用补读；其余产品载荷的超限续读仍需完成；运行中批次已使用上述引用读取，不能声称已实现整个产品快照有界且完整可读。Trace 展示在格式化前另限制为 1,024 节点、16 层、16 KiB 紧凑投影，先脱敏敏感字段、路径及图片字节；超限整段省略，不先缩进序列化完整对象再截取。长度计算、原生 JSON 解析、DTO 克隆及多个选择的累计范围仍需核算。

计划页签名固定 Session、记录水位、原始叶子、文档候选及异常修订回退位置、下一实施祖先；Backend 重启后旧令牌失效。每页允许没有计划但仍有 nextCursor，客户端必须续读。64 条修订共用页内预算，不能按每个计划重新获得 64 条；合法元数据依照产品生成的文件名与时间格式限制，原生记录完整保留。冷态当前选择的必要祖先证明和特定正文读操作不属于该页计数上限；不要将计划页范围描述为整个快照或整个进程的硬内存上限。

执行顺序：优先补齐图片元数据/DTO 数量与产品快照的整体预算及超限续读，其次限制长文本、未保存编辑草稿和已加载历史范围；现代计划目录已停止自动累计加载。同步 SQLite 是否迁到独立存储线程，应以提交耗时、锁等待及事件循环延迟的运行证据决定；不为消除同步等待直接改变已批准的持久性语义。上述工作均保持四表字段不变。

上述成本与“扫描整个 Session 的消息内容定位工具”不同：工具详情先用调用事件及原生 Entry 索引确定正文，之后只在命中的 Assistant 中提取对应 ToolCall 块；该局部解析是必要的。冷态产品投影的祖先证明读取结构身份，不读取全部消息正文，但成本仍随分支深度增长；图片请求内的重复关联、完整计划目录的累计读取和单个大正文读取也不能因为已有索引而视为有界。性能验收应同时记录查询范围、解析字节、单帧大小与事件循环延迟，不只核对索引是否存在。

## 7. 事件契约、seq 与幂等

### 7.1 事件分类与载荷

全部公开事件载荷包含版本，事件包络包含记录 id、sessionId、可空 runId、可空 toolInvocationId、可空 seq、type、createdAt 和严格类型 data。toolInvocationId 直接映射数据库外键，工具生命周期和审批事件必填，工具发起的 question 事件也填写，其余公开事件为空；不以 data.invocationId 建立另一套归属。内部记录类型单独定义，不能按 tool. 前缀或 seq 非空推断公开白名单。

| 事件类型                                                           | 必要语义                                                                                                        |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| run.created                                                        | 本次登记已确认；引用原始输入，不复制正文，标明新问题或历史问答首次登记                                          |
| run.reopened                                                       | 合格的显式继续，引用继续目标和标记，不产生新 Run                                                                |
| run.status_changed                                                 | 非终态控制变化，带前后状态                                                                                      |
| run.cancel_requested                                               | 持久取消意图及稳定原因                                                                                          |
| run.completed / run.failed / run.cancelled / run.interrupted       | 唯一终结变化，与 Run 终态及清理事务对应                                                                         |
| model.request_started / model.request_finished                     | 一次实际模型请求的开始与结束；请求起点在分发前提交，不新增模型调用表                                            |
| model.text_delta / model.reasoning_delta                           | 标准化合并展示片段，仅保存允许展示内容                                                                          |
| model.retry / model.output_discarded                               | 实际重试或输出作废，与响应关联，不把草稿当成正式结果                                                            |
| message.committed                                                  | 完整消息已保存，携带 Entry/记录引用及适用的 responseKey                                                         |
| tool.created / tool.input_committed / tool.result_committed        | 输入、实际输入变更和最终结果的唯一关联；包络带 toolInvocationId，data 带消息级身份及正文 entryId，详见第 6.2 节 |
| tool.status_changed / tool.completed                               | 调用状态和整树完成，包络带 toolInvocationId，data 带消息级身份                                                  |
| approval.requested / approval.resolved                             | 审批请求和最终决定，包络带 toolInvocationId，data 带审批 ID                                                     |
| question.requested / question.resolved / question.cancelled        | 本地用户问答控制事实；工具发起时包络带 toolInvocationId，不承诺重启恢复原交互                                   |
| context.compacting / context.compacted / context.compaction_failed | 压缩阶段，完成时引用原生压缩 Entry                                                                              |
| session.settings_changed / session.forked                          | 无独立 Run 的会话变更，runId 和 seq 为空                                                                        |
| session.compacting / session.compacted / session.compaction_failed | 手动压缩等无独立 Run 的上下文操作，runId 和 seq 为空，完成时引用相应原生 Entry                                  |

同一终态变化不再额外追加一条 run.status_changed；重复回调不得产生重复业务事实。Run 内的自动压缩使用 context 事件；手动压缩使用对应 session 事件，不产生 Run 级 model.request 事件或文本预览，原生摘要与 usage 仍完整保存。所有事件类型的作用域通过 Protocol 和分类约束固定，不能任意放宽空值规则。

### 7.2 seq 分配和排序

- seq 由 Backend 生成，Pi 不提供。每个 `(session_id, run_id)` 的公开事件从 1 递增；内部正文行、会话级事件和其他 Run 不占序号。
- 在同一 SQLite 写事务中通过 Run seq 索引按 seq 降序取一条，条件显式包含 seq 非空，从下一值为批次逐条分配；同事务仅取一次，之后在批次内递增，不逐记录或逐 chunk 重查。单一受管写入所有者串行提交，条件唯一索引兜底。事务内已有写入也计入下一序号，不能嵌套批次重复从旧水位开始。
- 回滚不推进已提交水位。显式继续沿用原序列，已提交事件不修改归属、不重编号；本期不裁剪，因此已提交序列连续。
- seq 表达提交顺序。1 秒缓冲中的文本可能晚于立即提交的取消等控制事件，不能用 seq 推断实际片段生成时间；响应及文本位置决定草稿归并。
- Run 查询按 seq 排序，会话记录及原生恢复按 id 排序，created_at 不作为唯一顺序依据。

### 7.3 重复提交

状态变化、正文及其调用关联事件、审批决定共用一个事务，只有预期状态更新成功或首次正文提交时追加事件；重试返回已确认事实，不再分配新 seq。调用关联事件由第 5.3 节的同步写事务保障唯一性和幂等，不因输入未改变而重复追加 tool.input_committed。重复关联仅接受相同 Run 和完整事件正文（含 entryId、messageId、toolCallId），不以正文相似接受另一 Entry 的改绑，也不改写已提交事件；冲突不能最后写入覆盖。

文本批次在提交确认后才出队；仅对明确回滚的本地事务重试，不能在提交结果不明时盲目重放整批。存储故障进入受控收口；模型请求和副作用不因事件写入失败自动重跑。

未新增通用 prompt 的持久幂等键。响应丢失时查询快照和已有 Run，不自动重发 POST；图片入口继续沿用自身 requestId 去重，不能用 Run ID 替代入口接受身份。

## 8. Run 状态机

未结束状态：pending、running、waiting_approval、waiting_input、cancelling。结束状态：completed、failed、cancelled、interrupted。

| 来源                                                 | 目标                             | 条件                                             |
| ---------------------------------------------------- | -------------------------------- | ------------------------------------------------ |
| pending                                              | running                          | 原始输入、Run 及首次分发事实已保存               |
| running                                              | waiting_approval / waiting_input | 所有可继续工作已阻塞，存在对应交互               |
| waiting_approval / waiting_input                     | running 或另一等待状态           | 交互变化后重新计算实际阻塞                       |
| pending / running / waiting_approval / waiting_input | failed                           | 已确认生成或本地基础设施失败，相关工作退出       |
| running                                              | completed                        | 无后续模型工作、工具和交互已退出、结果及清理完成 |
| 任一非 cancelling 未结束状态                         | cancelling                       | 持久取消意图先保存                               |
| cancelling                                           | cancelled                        | 全部本地执行和必要收尾完成                       |
| pending / running / waiting_approval / waiting_input | interrupted                      | 原执行器不存在，完成启动对账                     |
| failed / interrupted                                 | pending                          | 用户显式继续、Entry 资格通过且旧执行已退出       |

有模型或工具可继续工作时为 running；全部阻塞时，审批等待优先于普通问答等待；cancelling 优先级最高。

运行聚合只统计当前操作的实际模型请求、已分发执行器和交互，普通 pending 声明不被误算为已运行工作。已知父编排器可在真正 await 子调用时显式暂停自身的可运行计数；其子调用仍独立计数。通用脚本或其他不透明执行器在可能继续计算时保守保持 running，不因已有子调用就推断父工具全部阻塞。工具状态及由其导致的 Run 状态变化同事务提交，活动计数由本批事件增量维护。

completed 表示问答正常收口，不表示每个工具成功。原生 length、deferred、error 等停止事实保留，不能把 Promise resolve 当作业务完成。completed/cancelled 不允许 continue 重开。

cancelling 只能收口 cancelled；迟到成功可以保存已开始调用的结果，但不能覆盖取消意图或开始新调用。若结果和回复已保存但 Run 结束事务未提交，恢复仍记 interrupted，不凭最后文本补造 completed。

## 9. 工具生命周期、审批与普通问答

### 9.1 ToolInvocation 状态机

| 来源             | 目标                                                     | 条件                                     |
| ---------------- | -------------------------------------------------------- | ---------------------------------------- |
| pending          | waiting_approval / running / failed / cancelled          | 确认输入、策略判断、拒绝或未开始取消     |
| waiting_approval | running / failed / cancelled                             | 决定与上下文复核通过，或拒绝、过期、取消 |
| running          | waiting_input / succeeded / failed / cancelled / unknown | 本地问答等待或确定性结果终结             |
| waiting_input    | running / succeeded / failed / cancelled                 | 本地用户问答得到回答、跳过或取消         |
| 任一终态         | 原状态                                                   | 仅补齐相同结果或整树清理，不得重新分发   |

终态为 succeeded、failed、cancelled、unknown。cancelled 仅用于可确认未产生未知外部副作用的取消；已分发外部请求结果不明为 unknown，AbortSignal 不证明远端已取消。waiting_input 用于本地交互工具，不通过该状态重放已有外部步骤。

### 9.2 正常调用顺序

1. 捕获完整可执行 Assistant Entry，同事务保存正文、message.committed、该批 pending 调用及各自 tool.created 关联；子调用以输入 Custom Entry 执行同一登记边界。校验失败使 Host 失效，阻止本批分发。
2. Pi 参数校验与预处理；无工具或参数非法则保存合法错误结果，不进入执行器。预处理改变输入时，同事务保存实际输入 Custom Entry 和 tool.input_committed；按第 6.2 节固定实际输入及本次具体工具对象。
3. 执行 allow/ask/deny；deny 提交稳定原因，ask 建立审批。每次子调用独立经过门禁。
4. 分发前复核 Run 未取消、Host 有效、工作目录、工具注册和审批上下文适用；事务条件更新 running、started_at 及事件，未更新不得执行。
5. 调用真实执行器。流式 partial 仅用于有界实时展示，不逐次保存完整结果；图片父工具按第 5.6 节调用单项子工具，以已提交子结果产生累计进度。
6. 等最终 Hook 和 Pi 归一化后，同事务保存根 ToolResult 或子结果 Custom Entry、附件清单、已知成败及唯一 tool.result_committed 关联事件。
7. 全部后代可收口后，事务校验整树完成、提交根 finished_at 和 tool.completed。

发现与执行包装共享同一内部调用 ID，不能执行器内再创建第二条记录。子结果提交完成后才交回脚本，失败中止根脚本与后续调用；根脚本必须等待全部子执行退出，未 await 子调用也参与停止与清理。

根已有结果但子结果未齐时保留已知成败，finished_at 为空；恢复递归覆盖全部后代，包括已完成子调用。清理不覆盖已知成败和已有子完成时间。根耗时包含持久化收尾，不当作纯执行器耗时。

### 9.3 审批与普通问答

- 实际输入和工具对象固定后，同事务创建 pending 审批、waiting_approval 状态及事件，之后才展示请求。
- 决定接口校验 Session、Run、调用、状态和期限；首次处理 pending 决定时，还需核对当前 Host 中仍存活的审批等待对象及其上下文。审批内容按调用关联读取固定输入，批准不能修改参数；approve 只通过人工门禁，实际执行还需 running 事务。
- 同决定幂等，相反决定或过期/失效目标返回冲突；权限变化不等于人工批准，旧批准不跨调用复用。
- 已取消或结束 Run、已终结调用、Host 失效均不能批准后执行。已批准但未分发遇取消，保留审批决定，调用按未开始取消收口。
- 工具注册、Schema、权限配置或工作目录授权变化时，使受影响的等待对象失效，取消未决审批；已批准但未分发的保留决定并终结调用。决定处理与分发复核经过同一 Host 串行边界，不能在校验后静默换用新上下文执行。
- 普通 request_user_input 不作为工具审批，沿用问卷数据及校验；公开交互按内部调用 ID 关联，不新增独立问答业务表。
- 普通交互 Promise 只在内存，重启取消；question 事件可解释历史，不用于恢复旧 Promise。交互取消并等待执行器退出后才能收口 Run。

## 10. 接受、结束、取消与事务边界

所有 SQLite 事务使用同一受管连接、短事务和条件更新；不持有数据库事务等待网络、模型、用户输入或异步文件 I/O。

以下边界定义的是对外动作之前必须完成的持久化事实，不要求每行单独提交。尚未对外发布且可共用同一执行门禁的变更应合并：实际输入变更可与审批请求或 running 一次提交；根结果和全部后代已齐时，可与整树清理及完成事件一次提交。不得将应立即确认的审批决定、取消或终态留在 1 秒文本定时器中等待，也不能跨越副作用分发边界延后确认。

冻结 Entry 副本后，在事务外完成必要的 JSON 校验及序列化；事务内复用准备好的写入语句并批量提交事件、引用和状态。只处理本批新增或受影响记录，不在每次写入中重扫会话、重新聚合历史或逐行更新整个调用树。

| 边界           | 同事务确认                                                              | 提交后才允许                                     |
| -------------- | ----------------------------------------------------------------------- | ------------------------------------------------ |
| 接受新问题     | 原始输入和前置 Entries、附件清单、Run pending、叶子及 run.created       | 返回 RunHandle、首次模型分发                     |
| 模型请求开始   | 先前输入与必要变更、model.request_started、Run 状态                     | 发起实际模型请求；其事件记录 ID 成为 responseKey |
| 完整响应       | Assistant Entry、叶子、message.committed、可执行工具意图及 tool.created | 参数确认、审批及工具分发                         |
| 实际输入改变   | 新输入 Custom Entry、tool.input_committed                               | 展示审批或使用改变后的参数分发                   |
| 审批请求/决定  | 审批、调用状态及事件                                                    | 请求展示或确认决定                               |
| 工具开始       | 固定输入、running、started_at、状态事件                                 | 调用真实执行器                                   |
| 工具结果       | 归一化正文、tool.result_committed、附件清单及成败                       | 展示已保存结果或交回子结果                       |
| 整树完成       | 根完成时间、整树完成校验、完成事件                                      | 声明整树完成                                     |
| Run 结束       | 本轮收尾、Run 终态、终结事件                                            | 终态回执与最终 settled                           |
| 取消意图       | cancelling、原因、run.cancel_requested                                  | 禁止新分发并传播取消                             |
| 导航/设置/fork | 原生变更、叶子或新 Session、投影、附件及会话事件                        | 返回控制成功并更新客户端                         |

新问题独占预检后，通过 Pi 公开方法取得真实输入 ID，再将待提交输入与 Run 一起提交。失败整体回滚，不发布接受；使内存 Host 失效，不能保留一份被当作成功的新输入。扩展 handled 且无问答时返回 handled，不创建 Run。

continue 同事务保存受控重开、既有续写标记、叶子和 run.reopened，再返回同一 Handle。follow-up 到消费点先提交上一问答结束，再接受下一输入。

图片创作入口额外先将文件归入会话，再在接受事务确认 intent、User、附件清单和接收事实，其重复 requestId 仍返回原回执；普通图片工具无需预先有入口记录。

取消先持久化意图，停止新模型准入、工具分发和审批执行，再取消内存交互并传播 AbortSignal。等待已开始模型、工具、回调和已受理写入退出，保留迟到结果；追加现有停止标记并在最终事务提交 cancelled。无本轮回复时只针对本 Run，不误标上一轮。

`POST /abort` 的 204 表示持久停止和本地收尾已完成；指定 Run 的取消不影响其他 Run，重复请求共享处理，已终态返回原事实。远端副作用不会因本地取消自动撤销。

手动 compact 不创建 Run；独立 `POST /compact/cancel` 只在现存 Host 的当前操作仍为手动 compact 时停止，不创建 Host，不取消后续问答或 Run 内自动压缩。现代 Desktop 的无活动 Run 停止动作使用此受限入口。

## 11. 流式预览、缓冲与 SSE 回放

### 11.1 默认 1 秒合并落库

模型增量通过校验并进入有界内存缓冲后立即向页面推送，不等待定时器或数据库提交。第一段未提交增量到达时启动 **1,000 ms** 计时，持续输出不重置；只合并同一 responseKey、内容块和类型的相邻片段。

| 策略     | 约定                                                                                 |
| -------- | ------------------------------------------------------------------------------------ |
| 定时提交 | 每批最老未提交片段约 1 秒触发，事务内为合并记录逐条分配 seq                          |
| 边界提交 | 响应结束、后续模型/工具分发、取消收尾和 Run 结束前立即提交，不等待定时器             |
| 记录分片 | 32 KiB 为单条合并记录建议上限，不是每次事务触发阈值；按 Unicode 码点分片，不破坏字符 |
| 容量预算 | 初始单 Run 256 KiB、实例合计 8 MiB，包含待写、在途批次及必要副本                     |
| 提前提交 | 单 Run 预算约 75% 或实例预算压力时尝试提前提交；硬上限或写入失败停止后续执行         |

一事务可写多条分片，按受限数量和字节预算拆批，不创建每 chunk 的 Promise 或无界等待链。同步 SQLite 事务必须短小，避免主线程长时间阻塞实时推送。复用现有单一业务写入所有者，不以新增 Worker、分库或第二写连接作为本期前提。

审批、取消等控制事实有立即提交路径，不排在普通文本定时器后等待。取消可能先于旧文本批次提交，使用响应和位置解释先后；Run 终结前等待已受理批次收口，不能终结后再追加迟到文本。

上述容量是实施初始值，需在授权验证时核对，不能声称性能已通过。1 秒是正常负载定时策略，调度与写入延迟使其不是严格持久化时限。

### 11.2 预览与已提交事件

- 同一 SSE 连接提供预览和持久帧，Protocol 显式区分。预览无持久 seq、无 SSE id，不推进续读水位。
- 已提交 Run 帧携带记录 id 和 seq，Run SSE 的 id 使用 seq；会话 SSE 的 id 使用记录 id。连接固定作用域，不混用游标；Run 已结束后仍可收到合格显式继续产生的后续事件，不能把曾经见过终态当作此 Run 的永久事件水位。
- 每次实际模型请求先提交 model.request_started，用该记录 ID 作为 responseKey，无需新 UUID 或数据库列。重试为新请求及 responseKey。
- 预览和合并记录包含相同 responseKey、contentIndex、内容类型以及文本 startOffset/endOffset。偏移统一按 UTF-16 代码单元，容量统计按 UTF-8 字节。
- 页面按范围归并：已显示范围跳过，重叠只补未显示部分，缺口请求重新同步；收到已落库帧即使无新增文字，也推进持久水位。
- message.committed 将 responseKey 关联到完整消息记录，页面以正式内容替换草稿并忽略其迟到预览。作废输出按 model.output_discarded 清理，不把失败尝试与新响应拼接。

仅允许展示的文本或可见思考增量可以提前投递；流中工具参数不获得执行许可，审批、结果及终态仍提交后发布。原生 Pi 事件不得随意添加自定义字段，新增包络放在 Meerkat Protocol。

既有非终态工具进度可作为按内部调用 ID 关联的有界临时 frame 继续实时展示，不携带持久 id/seq，不代替已保存结果；重连由调用状态和已提交子结果重建当前进度，不把每次 partial 保存为完整通用结果快照。

当前传输以 `live` 包络表达产品 state、扩展 UI/错误及非文本 Pi 事件，携带 Session、可空 Run/调用身份和 `atRecordId` 关联水位；它不推进持久游标，工具 update 必须有真实调用身份。`session_snapshot.product` 提供同读视图的产品和历史首页，草稿仍独立分页。会话和 Run 详情流保留跨 Origin 可读的 `X-Meerkat-Runtime-Protocol: runtime-v1` 以兼容旧客户端；新客户端依据内容类型、首帧、事件结构、身份和游标校验，不发送协议选择参数。

全局 `/api/sessions/overview-events` 使用独立的概览帧和通知页。先订阅后固定通知起点、分批发送轻量摘要，再交付合并后的变化及通知。通知只从已有持久记录分页读取，客户端以已消费页的扫描水位恢复；临时忙闲和标题通过重连摘要校正。该流不附加版本响应头，不产生新的持久事件。

### 11.3 快照与重连

Run 事件以 afterSeq 续读，会话事件以 afterId 跨 Run 续读。Run 快照返回 latestEventSeq，会话快照返回 latestRecordId，水位与正式状态及正文页来自同一数据库读视图。

重连先建立有界订阅，再在对应 Session 的串行边界取得该读视图以及活动草稿的位置快照，随后续读水位之后的事件。数据库是持久补齐来源，提交通知仅唤醒；预览与已提交文本按 responseKey/位置去重，避免订阅与快照之间丢帧或重复。

草稿只在连接建立和重新同步时取快照，不每 chunk 发送整段增长文本。订阅队列按帧数及字节双重限制，并设置包含预览、持久帧和快照的实例扇出字节预算，与待写文本预算分别计量；慢客户端超限时断开并重连，不建无界预览缓存。同进程断线可以恢复内存尾部；进程异常退出时，正常负载下最近约 1 秒未提交的预览可能丢失，不能承诺严格 1 秒上限。

重启以已提交完整消息和持久增量重新同步；增量只恢复界面 partial，不作为正式 Pi 消息、继续许可或工具输入。最终历史与模型上下文始终从完整 Entry 恢复。

草稿页以 responseKey 和快照 latestEventSeq 固定读取范围，每页最多 100 个已提交片段及 512 KiB data 载荷；不透明 nextCursor 同时绑定 Session、Run、响应和上界。后续响应完成或 Run 继续不改变原分页范围。读取方必须续页至结束，再按位置与未提交预览及水位之后的事件归并；不得将首页当作完整草稿或为了重建 partial 回放全部已结束响应。大草稿依靠分页保持单帧有界，不在服务端保留第二份完整文本缓存。

## 12. 恢复与一致性

### 12.1 启动前提

正式和开发数据根分别使用既有位置。Backend 在建库或写入前取得数据根排他锁，获得所有权后才处理陈旧 Run、工具及审批，避免第二进程误恢复另一个进程。

业务库启用外键、WAL 和 busy_timeout；显式采用 synchronous=FULL 作为提交策略，不仅凭 WAL 推断断电保证。不迁移独立 telemetry 格式，不让观测故障决定业务恢复。

恢复完成或明确隔离后才接受新问题；SQLite busy、回滚失败、引用损坏和磁盘错误不得被吞掉。内部待提交 Pi 对象不作为已保存事实。

启动先通过 pending 审批状态索引核对其活动 Run 和等待调用归属，再按活动 Run 和未完成调用的条件索引分页读取候选 Session。未决审批只扫描该子集一次，不在每个会话或每页重新扫描。没有原生追加需要的 Run 直接在控制事务收口；只有需要补结果、停止标记或活动图片请求的接收/未执行结论时才恢复完整原生记录并安装临时追加捕获，不创建 AgentSession、模型或工具执行器，处理后立即释放。常规启动不重复执行全库 foreign_key_check；正常提交始终启用外键。

缺失根结果时，通过 Pi 父索引仅读取原 Assistant 的尾部子树，并核对全部已提交结果的消息级关联及 Pi 声明顺序。以最后提交的 Pi Entry 为当前位置，只恢复其所属且唯一合法的原 Assistant 尾部路径；候选不属于当前路径时拒绝恢复，不切到其他分支继续执行。子结果先分别收口，再将缺失根结果和保留的失败 Assistant 同批提交，避免恢复中途只保存部分原生批次而丢失继续依据。恢复后的原生追加尾部直接成为当前位置，不保存独立指针或在 finally 中恢复旧位置。原生恢复逐页校验父节点已在此前出现，缺失、逆序和循环均拒绝进入 Pi。

尚无 Run 的图片接收不在启动时主动恢复；会话 Host 首次加载时沿原生接收事实对账，没有 User/Run 的接收恢复为 not_accepted，不补造输入或 Run，保留来源预留供显式重提。已存在 intent/User 时沿既有指纹和直接子关系修复。活动图片 Run 的接收和未执行结论在同一追加批次写入当前尾部，以请求及 User ID 关联目标；先收口工具，再保存必要的未调用结论，最后结束 Run，重复启动不重复追加已有结论。

### 12.2 恢复矩阵

| 已提交情况                                     | 恢复动作                                                               | 禁止行为                                  |
| ---------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------- |
| 无新 Run 接受事务                              | 不显示已接受的新问答，丢弃旧进程未提交对象                             | 从内存痕迹或事件预览补造输入/Run          |
| 图片 receiving，尚无 User/Run                  | 会话 Host 首次加载时对账并写入 not_accepted，保留来源预留              | 创建虚构 Run、自动重提                    |
| pending Run                                    | 取消本地未决交互，Run interrupted                                      | 自动第一次分发                            |
| waiting_approval / waiting_input               | 审批或问答以 BACKEND_RESTARTED 终结，Run interrupted                   | 恢复旧 Promise、默认批准                  |
| 工具 pending / waiting_approval，无 started_at | 合成 not_started 结果并终结未分发调用                                  | 标记副作用已发生                          |
| 工具 running，无最终结果                       | 外部调用 unknown；纯本地交互按可确认取消终结                           | 因工具名、幂等提示或 AbortSignal 自动重放 |
| 图片父调用中断，已有部分子结果                 | 保留子结果和附件，已分发缺结果项记 unknown，其余未开始；生成父恢复汇总 | 重新执行父编排或请求供应商补图            |
| 根已有最终结果，后代未收齐                     | 递归终结或补齐后代，再同事务整树清理，保留已知成败                     | 跳过已完成后代或重跑脚本                  |
| 回复已保存，Run 无结束事务                     | 保留正文，Run interrupted                                              | 只凭最终文字推断 completed                |
| Run cancelling                                 | 等必要恢复收口、补齐合法停止标记，Run cancelled                        | 回到 running 或新分发                     |
| 只有已提交流式增量，无完整消息                 | 界面展示中断 partial，保留既有继续资格要求                             | 拼成正式 Assistant 或执行半成品 ToolCall  |
| 原生引用、调用事件关联、归属或结果冲突         | 隔离执行，报告 STORAGE_CONSISTENCY_ERROR，保留数据                     | 当成 not_started 或空结果继续             |

除 cancelling 按取消流程终结外，其他未结束 Run 完成对账后进入 interrupted。已结束 Run 不自动重开；新调用和审批只能通过明确操作产生。恢复事务也追加相应公开事件，seq 接着已有水位增长，重复恢复不重复创建相同事实。查询无结果事件时先核对调用状态：非终态可按矩阵合成恢复结果；新调用已提交终结事实却缺少结果关联时应隔离，不能重新合成并掩盖损坏。

新写入的完整结果、调用关联事件和成败同事务提交，正常路径不存在旧式“JSONL 正文已写、SQLite 引用未提交”的窗口；历史已知 succeeded/failed 但正文不可恢复时仍保留成败，以恢复结果明确说明输出不可用，不能用未知覆盖已知结果。

### 12.3 文件、附件与删除

附件文件存放在 `sessions/<sessionId>/attachments/<sha256>.blob`，上传暂存区为 `uploads/attachments/`。每次上传有独立附件 ID 和显示名称，内容相同只在所在目录内去重。`attachment` 记录会话归属和文件元数据；复合主键保留 fork 继承的附件 ID，暂存区的 NULL 会话由部分唯一索引约束。不再维护 Entry 级引用、临时工具 owner 或引用计数。

上传在输入处理前归入会话；失败后已归档文件仍保留，可用原 ID 在同一会话重试。归档和 fork 先复制到临时文件，再用可写句柄刷盘并重命名为目标文件；Windows 不支持用只读句柄刷盘。工具图片直接写入会话目录。文件先保存，再提交结果和消息清单；文件与 SQLite 不原子提交，未使用文件也随会话保留。已提交消息指向缺失文件时显式报错，不伪装为空或自动再生成。图片编辑来源仍通过当前分支的消息清单校验，文件存在不等于来源可见。

fork 按继承的附件清单复制文件和元数据；支持的文件系统可使用写时复制，两个会话独立保留和删除。整 Session 删除先停止并等待执行退出，再清理包含计划及附件的会话目录、公开事件、审批、调用、原生记录与 Run，最后删除 Session 并级联清理附件元数据；不得通过直接删调用或 Run 触发历史丢失。项目及 worktree 文件遵循既有保护边界。

当前附件直接使用会话私有目录与元数据，不复制或转换旧全局附件。

## 13. 独立图片工具与功能适配

### 13.1 工具边界及参数

generate_images 是参数驱动的通用图片工具，不要求进入图片模式、已接受 imageRequest、角色或分镜任务。能否执行取决于模型能力、附件访问、实际输入及统一权限门禁，解除入口依赖不等于自动批准付费调用。

| 参数                    | 约定                                                          |
| ----------------------- | ------------------------------------------------------------- |
| prompt、operation       | 实际描述及 text-to-image、image-to-image、image-edit 意图     |
| providerId、modelId     | 配置模型身份；可用默认值在审批前解析，不允许执行时换模型      |
| count                   | 工具显式参数，默认 1，范围 1–4；本期表示串行计划生成请求项数  |
| sourceAttachmentId      | 图生图/编辑必须提供可访问来源，文生图禁止；不隐式读取页面来源 |
| aspectRatio、resolution | 所选模型支持的规格；缺省默认在实际输入确认时冻结              |

风格模板、角色和分镜描述由功能层组织进实际 prompt；requestId、originalRequestId、重试项、替换目标不进入通用工具参数。入口提供的默认值和用户明确约束由输入预处理校验，不允许静默覆盖数量、丢弃来源或改变编辑意图。

generate_images 按 count 串行调用 generate_image，不新增并发或上游原生批量开关。每项供应商请求可能返回多张，实际图片数单独记录，不承诺等于 count。count=3 且三项均进入时，记录一条父调用和三条真实子调用；中断前未进入的尾部项不造子调用记录。若供应商一次请求返回三张，只对应一条 generate_image 调用。

角色多视图或不同镜头的提示词与依赖由功能层编排，不能藏入通用图片工具。视频任务可按需复用 Backend 图片函数，继续自己的任务和资产归属，不为了复用制造 Run 或 ToolInvocation。

### 13.2 结果和恢复

新结果使用 meerkat.image-result.v1，区分单项生成与批次聚合。单项结果包含固定实际输入、非敏感执行快照、outcome、canonical 图片引用、合法响应统计和停止事实；父结果包含 count、按顺序聚合的项状态、子调用 ID、结果 Entry ID 和图片摘要，不要求嵌入入口 ImageRequest。嵌套单项结果使用通用子结果 Custom Entry 保存，直接发起的单项调用和模型发起的批次聚合使用原生 ToolResult 保存，按调用事件定位正文，不额外持久化累计状态快照。

没有已提交最终结果的中断恢复允许 executionSnapshot 为空；不能读取当前配置冒充历史执行快照。入口消费记录可保存 toolInvocationId 以定点查询当前调用；本期不导入旧消费记录。图片卡片接收的 v1 形状只作为工具执行结果的派生 DTO，不额外保存第二份工具结果。

Backend 父工具通过 Pi 上下文发起子调用；单项执行器只接收固定输入、已验证内部调用 ID、模型/附件能力及 AbortSignal，不调用 SessionImageRequests.executable/consume 或读取页面停止状态。输入、结果和附件仓储按内部调用 ID 验证 Session、工具名和未完成调用，不能裸 toolCallId 查询。

父实际输入在编排前保存，子请求前保存自己的实际输入及 running；保存 canonical 后同事务提交子最终结果及正式附件引用，之后才允许显示已保存或开始下一项。单次响应有多图时，已校验并完成结果事务的图片才计为已保存；保存部分输出后失败的子结果可以保留已确认图片和明确失败信息。未知结果、输出持久化失败等情况停止后续调用，不自动补图。

新调用恢复按父固定输入、已登记子调用及其结果完成，无需活动入口。批次已有一项成功、第二项 running、第三项尚未登记时，恢复为成功/unknown/not_started，并提交父恢复汇总，不继续第二或第三项。父聚合结果是否返回错误按实际可用输出和错误语义确定，子调用 unknown 不被父摘要覆盖成成功，Run 仍按中断流程收口。

若只有父 running 且无子调用，可确认该编排未发起生成子请求；如果子调用已 running 但无结果，只能标 unknown。原生 ToolCall 是否存在不能替代分发事实。独立 generate_image 被 Codemode 调用时使用相同单项恢复规则。

本期不导入开发阶段的旧快照，不为旧 HTTP 请求补造从未存在的嵌套调用；数据边界见第 15.2 节。

### 13.3 图片创作入口

入口 requestId 继续负责接收、去重、消费和停止；Run 负责问答，调用 ID 负责真实执行。入口 intent/User/消费关联等既有 Custom Entry 保存在 SQLite，不强加给普通工具调用。

入口仍可限制每提交最多消费一次；该关联必须在供应商请求前与调用实际输入确认，写入失败禁止执行。v1 结果按已保存消费关联投影到图片卡片，无入口关联则按普通工具结果展示。

再生成、明确失败项重试和替换由入口解析历史，发起新调用并保留原参数约束；旧 ToolInvocation 不重开，未知项不自动重试。入口停止转为当前 Run 的取消，保留其查询和停止事实；执行器仅使用取消信号。

## 14. HTTP、Protocol 与客户端

### 14.1 类型与快照

共享 DTO 和 Zod Schema 放在 `@meerkat/protocol`，包边界公开导出；Desktop 与 Backend 仅通过该契约共享类型。

| 类型                           | 必要内容                                                                                                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| RunHandle / RunSummary         | id、sessionId、status，摘要再含时间及可空 resultCode，不重复原始输入 ID                                         |
| RunAcceptance                  | disposition=accepted/queued/handled，可空 RunHandle；queued 不承诺已创建 Run                                    |
| ToolInvocationSummary / Detail | 内部调用身份、Run、消息、父关系、状态、时间；详情按调用事件索引定位并验证完整输入结果，区分未完成与历史正文缺失 |
| ToolApproval                   | ID、调用、状态、时间和按固定输入生成的安全摘要                                                                  |
| RunEvent / SessionEvent        | 白名单事件，记录 id、所属作用域、可空 toolInvocationId 和适用 seq；INTEGER 以十进制字符串传输                   |
| StreamPreview                  | responseKey、内容块、类型、偏移及 delta，无持久 id/seq；临时工具进度使用调用 ID 关联的独立 frame                |
| SessionSnapshot / RunSnapshot  | 正式状态、正文页、适用的 latestRecordId/latestEventSeq，以及合法活动草稿和位置                                  |

state/isStreaming/isCompacting 保留各自 Host/Pi 语义，不能只用 activeRun 是否为空判断所有操作是否忙碌。回复合并、复制、分页、引用及停止资格保持现有 Entry 关系。

### 14.2 接口目标

| 接口                                                                      | 目标行为                                                              |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| POST /api/sessions/:sessionId/prompt                                      | 202 RunAcceptance；图片入口保留原回执字段并增加 RunHandle             |
| POST /api/sessions/:sessionId/replace                                     | 新输入、新分支、新 Run 回执                                           |
| POST /api/sessions/:sessionId/continue                                    | 保留 continuationEntryId，返回同一问答 RunHandle                      |
| 现有计划实施、steer、follow-up                                            | 计划增加 RunHandle；steer 可带当前 Run；follow-up queued 时不预造 Run |
| GET /api/sessions/:sessionId/runs                                         | 分页查询已登记全部分支 Run                                            |
| GET /api/sessions/:sessionId/entries/:entryId?offset=0                    | 按精确 Entry 引用读取最多 256 KiB UTF-8 字节分片，Base64 传输         |
| GET /api/sessions/:sessionId/runs/:runId                                  | 验证所属 Session，查询摘要和适用快照                                  |
| GET /api/sessions/:sessionId/runs/:runId/entries?afterId=...              | Run 原生正文分页，记录游标不能混用会话 Entry ID                       |
| GET /api/sessions/:sessionId/runs/:runId/tool-approvals?cursor=...        | Run 审批摘要页，通过调用关联读取，不逐条加载输入                      |
| GET /api/sessions/:sessionId/runs/:runId/draft?cursor=...                 | 当前未完成响应的固定水位草稿页及续页，不产生执行许可                  |
| POST /api/sessions/:sessionId/runs/:runId/cancel                          | 取消指定 Run并等待本地收尾，终态幂等                                  |
| GET /api/sessions/:sessionId/runs/:runId/tool-invocations                 | 调用分页，支持直接父调用过滤，不默认无限展开                          |
| GET /api/sessions/:sessionId/tool-invocations?id=...                      | 最多 32 个精确调用摘要、正文定位及同读视图水位，不物化正文            |
| GET /api/sessions/:sessionId/runs/:runId/tool-invocations?view=unfinished | 按内部 ID 分页读取未完成集合，水位与列表同读视图                      |
| GET /api/sessions/:sessionId/tool-invocations/:invocationId               | 详情查询，必须关联同一 Session 的 Run 与调用事件                      |
| POST /api/sessions/:sessionId/tool-approvals/:approvalId/decision         | 严格对象 decision=approve/reject，返回持久审批事实                    |
| GET /api/sessions/:sessionId/runs/:runId/events?afterSeq=...              | Run 公开事件分页或 SSE；Last-Event-ID 使用该 Run 的 seq               |
| GET /api/sessions/:sessionId/events?afterId=...                           | 会话级持久事件和即时预览；Last-Event-ID 使用记录 id                   |
| 现有 entries?since=entryId、history?before=cursor&leafId=...              | 物理追加使用 Entry ID；历史使用固定分支签名游标                       |

事件端点以 Accept: application/json 返回分页，以 text/event-stream 订阅。Run 快照、历史事件查询不会为了读取而启动 Pi 执行器。内部 Pi Header/Entry 不作为普通 SSE 事件；条目接口返回原生正文及精确引用。

列表默认 20、最大 100；事件页默认 100、最大 256，并限制载荷字节，单条过大时通过正文引用按需读取。事件游标校验规范十进制格式、范围和作用域；Run seq 高于最新水位拒绝，不跨 Session/Run 复用。Run/调用列表仍按 `(created_at, id)` 稳定分页，使用绑定过滤条件的不透明游标。内部 id 有间隙是正常情况，记录 id 不能作为 Entry ID 或 Run ID 解释。

Protocol、LocalClient、CLI 和 Desktop 统一使用当前持久协议。接收回执必须符合当前契约；协议校验失败直接报错。

工具审批 UI 使用持久审批接口；普通 /ui/:id/respond 仅回答当前有效的非工具审批请求。

### 14.3 错误语义

沿用 SESSION_BUSY、SESSION_CONTINUATION_INVALID、SESSION_ENTRY_CURSOR_INVALID、SESSION_UI_REQUEST_EXPIRED。新增并同步客户端映射：

| 错误码                                                              | HTTP | 含义                                                      |
| ------------------------------------------------------------------- | ---- | --------------------------------------------------------- |
| RUN_NOT_FOUND / TOOL_INVOCATION_NOT_FOUND / TOOL_APPROVAL_NOT_FOUND | 404  | 不存在或不属于目标 Session                                |
| TOOL_APPROVAL_CONFLICT / TOOL_CALL_CONFLICT                         | 409  | 相反决定、上下文失效或固定身份/结果冲突                   |
| RUN_CURSOR_INVALID / EVENT_CURSOR_INVALID                           | 400  | 分页或事件游标无效                                        |
| STORAGE_CONSISTENCY_ERROR                                           | 500  | 正文、引用、归属、格式或结果冲突                          |
| STORAGE_BACKPRESSURE                                                | 503  | 新准入时缓冲容量不足；已接受 Run 则通过错误及收口状态表达 |

Run `resultCode` 表达 USER_CANCELLED、BACKEND_RESTARTED、RUN_ADMISSION_FAILED、MODEL_REQUEST_FAILED 或存储失败等业务结局，与 HTTP 请求错误分开。Protocol 摘要和 Run 控制事件统一使用可空 `resultCode`，与同事务保存的当前结局一致；显式继续时清空，旧结局仍保留在历史事件中。SSE 已建立后的存储失败不能伪装成功终态或通过同连接改写 HTTP 状态。

## 15. 建库基线

### 15.1 初始化

当前版本面向重新安装后的新数据目录，业务库直接应用 `0000_initial.sql` 建库基线及后续 DDL。初始化前取得数据根排他锁，失败时释放连接和锁；不自动清空已有数据。

### 15.2 数据边界

不提供旧 JSONL、工具记录、图片检查点、附件归属或配置与项目登记的数据转换；相应升级辅助源码、历史 SQL 和快照已移除。独立观测库仅初始化并校验格式版本 1，不升级历史格式。正式与开发数据目录仍分别使用 `~/.meerkat` 和 `~/.meerkat-dev`。

### 15.3 DDL 维护

Drizzle 序号从 0 开始，后续结构变更按序追加 SQL、快照和 journal。当前表、字段、约束及索引见 [数据库 DDL 维护](../database-schema.md)。新格式 fork 按第 6.2 节继承原生事实。

## 16. 实施拆分与验证

### 16.1 模块职责与顺序

| 范围                        | 职责                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------- |
| packages/protocol           | Run、事件、预览、调用、审批、图片 v1、严格 DTO 与错误契约                           |
| packages/tool-execution     | 已登记调用、固定输入和工具对象、门禁及结果契约；不依赖 Pi Session、图片表或宿主仓储 |
| packages/agent-tools        | 自包含图片参数和能力说明，不含图片入口消费或视频编排                                |
| Backend storage/session     | 同库事务、建库、完整 Pi 捕获与恢复、叶子、Run 调度、审批、seq、缓冲和重连           |
| Backend image-generation    | 父批次编排与单项工具、子结果和附件提交、入口适配和旧快照恢复                        |
| Backend server              | 作用域校验、回执、查询、事件分页/SSE、错误映射                                      |
| LocalClient / CLI / Desktop | 新回执、Run 状态、审批、预览位置去重、重连水位及协议校验                            |
| 文档                        | 同步数据库、Session API、图片、架构及模块说明，明确已实现与待验证范围               |

建议同一功能分支分阶段完成：

1. 契约和数据库目标：锁定表、索引、引用、seq、记录分类及建库入口。
2. Pi 外部存储适配：完整追加捕获、附件事务、恢复、叶子、导航和内存 fork；移除文件正常路径。
3. Run 与工具闭环：接受、continue、队列切换、取消、调用门禁、根子结果、审批及整树收尾。
4. 图片工具解耦：通用父子工具、v1 单项/聚合结果、逐项结果持久化及入口历史；不新增检查点表。
5. 事件和客户端：1 秒合并、即时预览、seq/id 作用域、快照和重连，保持现有回复交互。
6. 恢复核对：崩溃矩阵、全分支及附件，再同步现行文档。

中间结构不单独作为可发布版本，不先启用新回执却让旧执行器绕过事务。公开 Pi 方法、Hook 及队列的精确顺序在实施中核对；若无法满足持久化门禁，记录具体阻碍并修订实现方案，不改私有 Pi API 或恢复 JSONL 双写。

### 16.2 验收条件

以下是实施后的验收目标，不代表已运行验证：

| ID  | 条件                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------- |
| S1  | 新建和恢复只使用 SQLite 与内存 Pi，会话运行、导航和 fork 不读写 JSONL                                                |
| S2  | 完整 Entry、压缩、context_edit、label 和失败响应不丢失；纯导航重启后叶子正确                                         |
| S3  | 输入、Run 和附件接受原子提交；失败不返回接受、不分发模型或工具                                                       |
| S4  | 同 Session 活动 Run 由 Host 互斥和入口活动检查限制；无 Run 的独占操作不绕过 busy                                     |
| S5  | continue 同 Run、同原始输入、接续 seq；旧操作退出，资格和回复合并保持一致                                            |
| S6  | 编辑新分支、新 Run，旧历史保留；fork 不复制执行权限，共享附件安全                                                    |
| S7  | steer/follow-up 在正确消费边界归属，不把 HostOperation 或队列合为一个 Run                                            |
| S8  | 调用登记和正文关联同事务提交；工具事件通过外键归属唯一调用，预处理输入在审批和 running 前固定，partial 不执行        |
| S9  | 任意深度子调用独立门禁；子结果提交后才返回，保存失败阻断后续副作用                                                   |
| S10 | 子结果与附件清单同事务提交，根完成校验整树并保留子结果、会话文件和已知成败                                           |
| S11 | 审批表 7 列；输入固定、决定幂等，上下文变化使旧许可失效；重启取消未决，持久化批准不能恢复执行                        |
| S12 | 取消意图先保存；成功等待本地执行和写入退出，迟到回调不覆盖取消或其他操作                                             |
| S13 | seq 从 1 递增，内部/其他 Run 不占号，回滚不推进；重复事务不造重复业务事件                                            |
| S14 | 1 秒前页面已即时输出；持续 chunk 不重置定时器，普通连续输出按秒合并，控制边界提前提交                                |
| S15 | 预览不占 seq；已提交帧与草稿按位置去重，最终正文替换草稿，迟到预览不复活                                             |
| S16 | Run 按 seq、会话按 id 续读；快照水位一致，连接建立与重连无事件空隙                                                   |
| S17 | 缓冲与客户端队列有界，容量或写入失败阻断后续工作，不发布虚假完成                                                     |
| S18 | 重启不重放工具或旧脚本，未知请求保守收口；partial 不变成正式模型输入                                                 |
| S19 | 普通图片工具无需 imageRequest；输入默认值与来源在审批前固定，恢复不依赖活动页面                                      |
| S20 | 图片按调用事件定位父输入和子结果、按 tool.created.seq 恢复项顺序；不建检查点表或列，不导入旧版，入口约束保留         |
| S21 | 每项生成真实经过嵌套门禁，父无直接供应商请求；未进入的尾部不造子记录，视频任务不制造聊天 Run                         |
| S22 | 新数据目录通过 0000 基线建库，当前库正常启动；不提供历史数据转换或自动清空                                           |
| S23 | 新启动不扫描旧 JSONL 或升级凭据；新格式运行不依赖旧文件，工作目录不自动删除                                          |
| S24 | 四表字段数 8/8/12/7；满足第 6.4 节分类索引、增量归属、批量正文、子树恢复及游标查询约束，普通查询不扫描整 Session/Run |
| S25 | Trace 可关闭或过期，业务仍可恢复；凭证、原始供应商响应和图片字节不进入事件/日志                                      |

实施阶段执行覆盖修改范围的格式、lint、类型和构建检查，不新增、维护或运行自动化测试。真实迁移、故障注入、模型调用、浏览器、SSE 重连和性能等运行验证需按用户另行授权进行；静态检查不作为运行成功证据。

### 16.3 实施进度

当前已经编写的基础代码：

- 冷态图片声明投影：Assistant 祖先定位仅返回身份，当前调用和继承/旧结果的声明校验使用定点 ToolCall 内容块读取。先查询位置、长度及名称匹配并检测重复 ID，纳入共享 8 MiB 预算后才读取正文；同读视图复用已解析调用块，不读取周边 Assistant 正文。此项保留工具和分支归属校验，SQLite JSON 解析成本及大消息运行矩阵仍待验证。嵌套 generate_images 已接通 canonical Custom 输入与结果，见本节嵌套图片定位进度。

- 客户端正文在途合并：原生 Entry、历史页和图片引用均接入 shared-entry-read，以连接作用域、Session 和 Entry 身份共用分片读取及一次原生解码。引用的 record/长度在首片及后来加入时分别核验，父身份在最终解码后核验；一个错误引用不使其他有效等待者失败。独立取消即时移除等待和回调，最后一个取消才中止底层；连接配置更换/重置取消旧任务，旧在途退出前不释放全局读取槽。任务/等待元数据有界，分发后不缓存原生正文，canonical 对象只读共享。尚未消除顺序读取和各自 DTO 的重复持有，不代表已加载历史或整体解码峰值已有硬预算，取消竞争及多通道运行矩阵仍待验证。

- 运行中图片引用：公开批次投影接入 invocationReference，只读取固定输入/子结果的定位及 SQL 标量，避免状态刷新重复加载 canonical 正文；执行与恢复的完整读取保持。Protocol 校验父子调用、消息、顺序和正文水位。LocalClient 的 ImageInvocationReader 按固定父输入隔离，增量保存最多 4 个已解码子项，检查实际参数和完整摘要，不缓存完整 Entry。Desktop 在可见范围附近加载，同一批次不随状态/水位变化重挂载，新结果到达只补读缺失项，读取期间更新合并至下一次选择，已展示图片保留。未补齐结果有明确加载提示；导航/卸载取消，和最终结果及历史动作共用图片读取队列。四表字段未变；此项仍需运行验证，不能替代全快照、全部图片 DTO 和前端已加载历史的总预算。

- 图片最终结果引用：新增 resultReference，保持四表字段及索引不变；大最终结果或图片窗口正文预算不足时，Backend 返回精确正文定位、状态和计数，冷态继承结果仅先选择标量身份，选中小正文才完整读取。LocalClient 的 getImageRequest 只读取状态，resolveImageRequestResult 显式补齐引用，逐片校验物理身份、长度及父关系，并核对工具、来源、请求和摘要。v1 到卡片的纯投影移至 Protocol 供两端共用。Desktop 在距可见范围 400px 内加载，卡片与消息替换共用单个在途读取、最多 64 个等待任务；取消的等待立即移除，引用切换重新挂载并释放旧详情，迟到正文只补展示，不改变控制事实。use-image-history-result 负责替换前的冻结参数补读和临时 Store 订阅；导航、分支、活动或队列变化时中止，结束后移除订阅，不再提交；文件读取失败显示不可用并禁用对应操作。补读得到的卡片 DTO 仅由组件局部持有，未另建全会话图片正文缓存；并发的原生历史读取已共享在途任务，但顺序读取和各自 DTO 仍可能重复持有内容，其成本尚未消除。以上不等于全部图片/快照预算已完成；SQL 计数、大正文解析及峰值和元数据数量仍待继续处理和运行验证；运行中引用见本节相应进度。

- 热态图片与整树收尾：图片结果按来源/调用身份增量分组，首次匹配及拒绝位置缓存最多 20 个请求、每请求 256 个查询；新增结果只检查未处理候选。图片 User 祖先链在普通消息间共享，证明仅处理首个相关 User 之后的图片 User，保留跨普通 User 的历史匹配，不再调用 getBranch().some()；冷态证明也改为共享不可变链，避免嵌套 User 集合的重复复制。无执行结果的图片收尾复用当前分支成员索引。根调用收尾改为定点读取根及 SQL 聚合校验，不再分配全部后代 DTO；结果关联核对并入同一校验遍历，完成校验仍完整、原子覆盖子树，附件不随调用回收。四表字段及索引未变。本项只有静态检查，尚无大历史或长调用树的运行证据；图片最终结果引用见本节相应进度，运行中详情已接通独立引用读取，快照总预算仍待完成。

- Protocol：Run、ToolInvocation、ToolApproval、严格事件白名单、无损整数游标、即时预览、图片 v1 单项及批次结果，以及对应错误码。物理 Entries 接口返回必需的 nextCursor；持久审批使用独立 session_tool_approval_request 产品请求，不修改 Pi 原生 UI wire 定义。
- Schema：业务库合并为 `0000_initial.sql` 建库基线及配套快照、journal；保留当前字段、索引及延迟外键，删除历史转换 DDL。结构维护见数据库文档。
- 仓储：同步写事务、批内 seq 分配、原生条目分页恢复、按调用事件定位正文、Run/调用游标分页、审批事实和根调用树清理。关联校验在同一事务内复用正文和 ToolCall 映射；父节点存在校验与最新尾部定位不读取完整正文。当前运行时调用详情增加最多 32 个调用的关联及正文批量入口，正文批次预算 8 MiB，同批共享 Entry 和 ToolCall 映射只解析一次，并返回结果定位避免重复查询。图片父子状态和编排器已使用。物理 Entries 和分支历史直接读取 SQLite，在同一读视图按游标、条数及 512 KiB 原生正文/引用预算分页，不创建 Host；签名分支游标直接续读，分页正文只读取窗口，跨页续写仅批量读取相关回复的结构投影。历史不附带全分支图片详情，已有 Host 时补充本页窗口。
- Run 接入：上传先归入会话，原始输入、附件清单和 Run 同事务接受；以真实队列消息区分 steer/follow-up，continue 按原始输入重开。模型分发前提交请求身份及 running，取消先提交 cancelling，等待工具退出后将新增停止标记和 Run cancelled 终态同事务提交；启动恢复与普通取消共用该捕获边界。旧异步操作不能继续追加原生记录。等待状态按当前模型和调用事实增量计数，与工具变化同事务保存；审批等待优先于普通问答，取消不被覆盖。图片父编排显式暂停等待子调用，通用脚本按仍可能计算的工作保守计数。
- 流式缓冲：即时预览、固定 1 秒提交、32 KiB 分片、Run/实例字节预算及失败封锁回调已接入 Host；文本合并、分片和编码移到事务外，单事务限制 64 条和 256 KiB。响应提交或作废后释放其位置索引；连接/快照可复制有界未提交尾部，不额外保留完整 Assistant 文本副本。LocalClient 和 Desktop 已接持久帧及预览，完整运行矩阵仍待验证。
- Pi 存储：新建、恢复、导航和隔离内存 fork 接入 SQLite；追加捕获先于恢复及 Pi 初始化安装，覆盖公开追加方法，使用返回 ID 与 getEntryCount() 核对。恢复后不全量重复提交，消息发布直接使用已捕获 Entry；取消目标及最终 Assistant 状态增量维护，不再创建历史 ID 集合。
- 工具身份：完整且未失败的 Assistant 提交后一次解析其调用集合，根调用按当前消息映射定位，子调用继承明确父身份；授权、执行和 Trace 不再按工具 ID 扫描历史分支，缺失身份直接拒绝执行，settled 后释放映射。
- 工具接入：完整 Assistant 与 pending 调用同事务保存；真实子调用开始时保存输入 Custom Entry，预处理改变输入时保存固定实际输入。执行包装复核工具对象、Schema、权限上下文和输入后提交 running；根 ToolResult 与子结果分别在原生追加和嵌套结果通知边界提交。子结果和附件 manifest 共用追加事务，根结果提交后校验整树完成；Hook 保存失败封锁 Host，并在 executeTool 的 await 边界锁存失败。普通执行、图片进度和 Host 恢复不再读取旧 tool_execution 或 checkpoint，默认启动也不再处理旧表来源。
- 图片工具：generate_images 通过 Pi executeTool 串行编排 deferred 的 generate_image，每次子请求独立授权、分发、持久化并返回已提交结果。输入默认值在审批前固定，每调用独立持有模型能力并在结束时释放；单项执行器一次调用供应商，允许响应多图，部分保存及未知结果如实记录。父子恢复按固定输入及真实结果聚合，不读取当前配置、不重放。入口消费及来源会话归属校验已并入正文事务，卡片使用派生 DTO；不再将开发阶段的旧快照及 owner 转换接入默认启动。
- 交互接入：人工审批先保存请求，再用审批 ID 展示；决定和取消在确认 UI 回执前保存，并绑定原操作的异步上下文。审批专用 HTTP 按 Session 归属和持久 ID 路由到现存 Host 的活动或排队等待对象，相同决定只返回已保存事实，过期或相反决定返回冲突；普通 UI 回答不处理工具审批。普通问答单独保存 question 事件及 waiting_input 调用状态，并进入 Run 等待聚合。
- 审批失效：Host 订阅配置成功生效边界，比较所属 Agent 工具策略、命令权限、MCP 和模型提供商；权限模式/Agent 关联及工具注册变化也撤销未分发许可。未决审批同事务取消，已批准的保留人工决定，调用等待 Pi 错误结果提交后取消收口；批量移除失效等待后再展示下一交互，不取消无关问答。准备、决定、实际分发复核运行时世代和工作目录授权，旧配置不再分发，空闲边界重建；删除所属 Agent 时停止并失效旧 Host，后续按已重新归属的元数据加载。监听器在创建失败或 Host 释放时移除，持久化失败封锁 Host。
- 运行时 API：Run 列表/快照、原生正文页、调用分页/详情、审批摘要页、指定 Run 取消及审批决定已接 HTTP、LocalClient 和 CLI；Desktop 的工具审批改用持久决定接口，普通问答保持原接口。GET Run 在同一读视图返回控制、记录/seq 水位、正文/调用/审批首批数据、固定响应的草稿首页及有界未提交尾部；正文页使用 Run 原生索引，审批通过唯一关联读取，不逐调用解析正文。草稿以响应边界索引定位，每页最多 100 条/512 KiB，不为快照回放已结束响应；游标绑定水位，后续完成或重开仍可续页。会话持久快照带活动 Run 草稿首页及产品首页。新增精确 Entry 引用分片接口，每次最多 256 KiB；客户端校验记录身份和总长度后连续解码 UTF-8，再校验完整 Entry，消息提交事件通过该路径取正文。原生列表与快照已返回 entryReferences/entryOrder，单条 16 KiB 内联及页 512 KiB 预算共享，精确分片校验引用的记录、总长度及父身份；现代工具结束改由调用事件及原生引用表达；产品快照在投影前的共享预算仍待完成。
- 接受回执：普通 prompt、replace、计划实施在原始输入及 Run 提交后返回 RunAcceptance；continue 保留真实 continuationEntryId 并带同一问答 Handle；图片回执必须包含已提交的 Run Handle。handled 不创建 Run，follow-up queued 不预造 Run，steer 可带当时活动 Run。LocalClient 校验当前接收回执；CLI JSON 输出接受回执，handled/queued 不等待不存在的新 Run settled。Desktop 保存回执及权威活动 Run；停止操作使用明确 Run ID，无活动 Run 时通过受限 compact/cancel 停止手动压缩。
- 持久 SSE：共享提交/预览通知按 Session 唤醒索引续读，覆盖 Host 卸载及后续新建。首帧 run_snapshot/session_snapshot，随后 committed/preview/live，仅 committed 带 SSE id；旧响应头仅用于兼容。产品快照在有效 Host 复用投影，无 Host 直接读取 SQLite 历史、计划和页内图片；计划和图片共享必要的活动祖先身份，不初始化 Pi。live 补充轻量 state、扩展 UI/错误和工具进度，工具 update 定点绑定内部调用身份；文本继续只走 responseKey/offset，普通 state 不克隆完整流式 Assistant。状态性能统计在读视图结束后补充并按共享 state 复用。每连接 512 帧/8 MiB，持久流共用实例 64 MiB，含在途帧，超限断开。HTTP 持有心跳、背压和断开清理，订阅不创建或固定 Host。LocalClient 按持久游标重连，CLI --follow 遵守 stdout 背压和信号退出；尚未进行 SSE 运行验证。
- Desktop：详情流依据首帧和数据契约校验，错误直接报告。连接先续完固定响应/水位的草稿页，再归并未提交尾部；偏移按 UTF-16 比较，重叠只补尾部，缺口重新同步。完整消息/作废关闭响应，迟到预览不自行开启草稿，稀疏 contentIndex 转为有序稠密展示数组。已提交帧即使无新增文字也推进游标；早于快照水位的回放不回退当前控制，迟到 live 状态不覆盖更新水位。持久消息按 Entry 引用读取，迟到或非相邻正文补读不移动当前位置，活动叶子由服务端已提交尾部及 state 确认。动画帧只保留最新显示草稿。未决子调用已接独立索引分页、元数据及正文定位补读；工具展示已使用 Session/Assistant/toolCallId 完整身份，故障矩阵仍待验证，不能宣称完整 S15–S17 验收成立。
- 中断恢复：HTTP 开放前先校验未决审批子集，再按活动 Run 和未完成调用索引分页处理候选；普通中断和仅需树清理的状态直接提交，确需原生追加时只创建短期内存 Pi 与捕获器，不创建 Host、AgentSession、模型或工具执行器。未决审批及本地问答按 BACKEND_RESTARTED 收口，已批准事实不恢复许可。cancelling 补齐同 Run、当前回复路径上尚未保存的停止标记后结束 cancelled，不误标其他问答；重复启动不重复追加标记。缺失根结果通过原 Assistant 尾部子树及已保存结果前缀证明归属，根批次和失败 Assistant 同批提交；拒绝恢复不属于当前路径的候选，恢复追加尾部即为当前位置。原生加载校验父链先后，歧义和一致性错误阻止开放运行时。无 Run 的 receiving 留待会话 Host 首次加载时对账；来源预留保留，无原输入不造 Run。活动图片 Run 每请求批量追加修复及未执行结论，始终追加到当前尾部并按目标 ID 关联请求，未执行结论在工具修复后、Run 终态前保存。上述源码尚未进行重启及故障验证。
- 存储初始化：在数据根排他锁内初始化配置并直接应用当前 DDL；旧会话、工具、附件和配置的数据转换入口及辅助模块已删除，不自动归档或清空已有数据。
- Trace 查询：按明确 Entry 或消息级调用身份读取正文，同页复用已读 Entry；续写预览只遍历必要祖先，查询不再恢复完整 Pi Session 或按时间猜测输入。
- 产品投影：Host 加载时建立模型、模式、思考等级、标题、计划及使用量索引；普通追加增量处理，分支导航重算必要路径。图片索引不通过全集补扫，追加时索引图片工具声明；snapshot 仅投影初始历史页，state 最多检查最近 104 个祖先和活动接收，history 已有有效 Host 时补充页内图片状态。客户端按原 Session/请求身份合并窗口，保留已加载旧卡片；请求投影仅判断当前分支归属，不反查旧消息被谁替换。图片提交不再复制全集和扫描 manifest：模式复用投影，来源按消息清单内存索引校验到首个当前分支引用，替换按 User/请求身份定位，异步文件读取后重新校验模式和来源；图片执行准备定点检查当前图片 User。轻量状态复用已知附件可用性，普通批次追加只增量扩展图片分支身份集合。无 Host 的图片详情及页内投影已接入独立 SQLite 读取，复用同一产品投影；当前结果按调用事件定位，根与嵌套继承结果使用消费记录和明确 Assistant 尾部；图片读取不再包含开发阶段的旧结果回退。User 只读取身份；冷态图片窗口的正文跨选择累计预算 8 MiB。计划首页和 state 改用 planPage，冷热读取共用同一仓储；每页最多 64 个文档候选、64 个首尾有效修订和 64 个祖先，无效元数据直接报错。按首次有效文档记录排序，修订仅在指定计划内索引读取；水位后的更新不混入旧页。元数据每条在 SQLite/JavaScript 边界前限制为 4 KiB，文件名最多 255 字符、ISO 时间最多 40 字符，不修改完整原生记录。选择仍复用图片所需的结构范围，找到最近有效选择后跳过更旧选择；实施续页从前页下一祖先继续，归并后保持首次有效顺序及版本去重。Host 的计划及接受版本未变化时不重复构建、校验和传输目录，新订阅快照不消耗已有订阅者尚待发布的变更。Desktop 不再自动续完目录，现代元数据与已确认接受记录各最多保留 128 条；省略字段保留窗口，新首页替换。历史卡片按所见版本展示，打开时按 ID 读取最新正文及元数据。实施前仅完成目标版本的有界分支证明，后端仍在真正接受时校验版本并拒绝重复实施。当前选择的必要祖先证明、异常元数据处理、编辑草稿及 JSON/SQLite 实际成本仍需核算和测量；整产品快照的预算尚未完成。单计划按计划 ID 索引；隐藏实施消息仅提取 details，读取 Markdown 复用既有路径/大小/版本规则。普通计划和图片读取不创建 Host。
- 客户端计划范围：移除自动补齐整个目录的 Hook 及累计归并路径；现代计划元数据/已确认接受记录各限制为 128 条，planPage 在 Store 仅保留范围身份，不继续持有首页数组；显式读写计划通过五字段白名单登记元数据，不在集合中保存 Markdown。新增目标版本 execution-status 端点，先以 Session/类型/计划普通索引定位，再过滤版本判断候选，再以最多 64 祖先/页完成固定水位和分支的证明；false 带续读游标不当作未接受结论。签名游标绑定目标版本且不能与目录混用。点击实施只保留一页目标证明，已接受则不发 POST；会话/分支/断线/活动变化和卸载会中止校验，迟到结果不分发。原 POST 互斥、版本校验、接受去重及不自动重发保持；未保存编辑和已加载历史范围不由该元数据上限覆盖。源码、DDL 及静态检查不能替代目录、导航竞争和重连的运行验证。
- Host 存活：每 30 秒检查可释放实例，闲置约 5 分钟或超过 8 个闲置实例时回收；执行、队列、交互、待提交数据、订阅、工作区变更及异步准备借用均参与保护。卸载期间的 get 等待旧资源退出；关停回收定时器并等待在途创建和释放。资源策略仍需运行验证，不构成活动 Pi 上下文的硬内存上限。
- 大正文与客户端读取：原生 Entries、分支历史、Run 正文页及产品快照已共用引用构建器；列表中的较大正文不整条跨 SQLite/JS 边界，图片窗口仅凭所选 Entry 身份定位请求。现代 live 追加改发精确引用，完整消息结束不重复转发。LocalClient 普通读取方法按单请求补齐所选页，原始持久流保留引用；Desktop 正文读取与流式投影分离，待取身份最多 512 个/1 MiB 元数据，同时仅持有一个源帧、一个正文结果及一个调用元数据批次。每个挂起 Promise 仅注册一个通知处理器，不因每个 token 重复绑定等待回调。新快照中止旧代读取，正文到达不推进旧控制水位；最终正文补齐前保留匹配草稿，复制和补页等待所选正文完整。读取完整正文仍需对应内存，尚未进行大正文、慢读取及重连运行验证。
- 正文准入：新增共用读取器，调用、图片和 Trace 先读物理 ID/UTF-8 长度再取完整 JSON，单次选择预算 8 MiB、每批最多 64 条。SQL 在取回正文前复核准入长度；超限未取回正文，缺失或变化按一致性错误处理。调用输入/结果批量读取，命中 Assistant 复用解析；Trace 内容及输入预览也用同步读视图，歧义引用只读元数据；格式化内容前先限制 1,024 节点、16 层、16 KiB 紧凑投影，敏感字段、路径和图片字节先替换，超限整段省略，避免缩进放大完整对象。冷态图片投影仅为导航读取 id/parentId，实际声明和结果单独准入；原先按组完整字符串进入 JavaScript 后检查长度的入口已移除。未改变四张表、原生历史引用和精确分片协议。冷态图片已接跨选择的正文预算；元数据数量、加载 Host 的正文/DTO 总范围，以及其余产品载荷的超限续读仍待实现；运行中输入/子结果已通过引用单独补读；SQL 长度/取片、解析和实际峰值需运行验证。
- 冷态图片读取：正文读取器支持跨选择共享准入；单次详情或历史/快照图片窗口累计最多 8 MiB 原始 JSON，已读 Entry 仅在该读视图内复用。接收先选最新本地状态与每身份首个消费，保留原先首个消费/首个结束语义；本地 intent 只读选定尝试，继承 intent 保留。fork 结果只以身份统计候选和当前分支匹配，消歧后才选择唯一结果；小正文准入后读取，其余返回结果引用。接收按来源/intent/User 建图，祖先按选定用户集合共享已验证前缀，最近 Assistant 定位也复用前缀；结果一次分派到用户/来源/调用身份，不再在每个用户循环中筛选整个结果数组。替换 intent 和直接 User 用同一查询关联。尚未限制全部继承尝试、SQL 分组和结构元数据数量，其余正文超限仍返回错误；图片最终结果已引用补读，运行中输入/子结果已接通引用续读，DTO 总预算、加载 Host 的相应范围和运行矩阵尚未完成。
- 嵌套图片定位：本地按 toolInvocationId → 输入/结果关联事件 → 精确 Entry 读取，Custom 正文复核完整原始身份。无本地调用或 Run 的消费直接报一致性错误，不回退旧结果；新格式 fork 才沿必要原生结构继承。热态按追加维护消费、固定输入及 Custom 结果索引。根与嵌套结果共用正文准入，较大 Custom 最终结果返回 image-custom-batch-v1 引用并携带原始 identity，SDK 校验后派生卡片。图片状态携带 toolIdentity，Desktop 在明确根 Assistant 处展示卡片并保留父工具行，跨页仅展示命中窗口的请求；有卡片的图片子树不重复显示图片。普通文本沿用已提交映射，不逐 token 重建定位。此项不新增表字段，也不代表必要结构查询、总量预算及运行矩阵已验收。
- 深历史续页：已使用同连接共享内存签名密钥的游标，绑定固定叶子、前页边界和下一祖先。签名续页不重复执行固定叶子到游标的归属证明；同一连续展示范围复用已验证续写分组，跨出时只处理更旧前缀，无续写标记时跳过分组遍历。父链要求父记录先于子记录，签名过期、篡改或范围不匹配返回原游标错误。Desktop 保存独立分页叶子，以令牌、固定叶子和前后页相邻关系判断合并；实时追加不改分页范围。完整跨页及超长回复矩阵仍待运行验证。
- 续写及页面历史：共享续写分析器支持逐条追加，只保存身份及分组事实；Host 随必要路径增量维护结构资格和有效标记，导航重建路径；模型输入按固定标记直接读取目标后的必要结果，不再每次取完整分支或逐工具筛选后缀。失败 Assistant 的工具结果按本次有效消息批次过滤，不因历史裸调用 ID 重复而删除后续有效结果；压缩或 context_edit 留下的无声明结果不进入模型输入。Desktop 会话投影已独立到 use-session-conversation，历史分组、文件摘要及时间轴摘要只随已提交历史变化；流式帧只更新对应分组及最新轮次摘要。普通 state 在正文待取期间也保留当前草稿，避免 Run 结束状态先到时清空尚未被正式正文替换的输出。渲染器已拆分持久前缀和动态尾部，分组状态在持久内容之后保存，纯文本只恢复必要尾部；历史行、工具树及全量调用身份集合不逐帧重建，待合并工具/思考数组采用写时复制，先前返回值不被后续预览修改。必要的最后持久文本保留在尾部，以处理空白预览时的复制入口；流式参数不复用旧参数投影。历史列表与动态尾部行分别复用，动作处理函数使用最近一次已提交页面状态；图片卡片按 User 和活动来源索引读取。时间轴复用持久轮次，仅已展开预览消费动态摘要；轮次 DOM 节点在注册变化时建立文档顺序，普通布局刷新二分定位后只测量可见范围，相同可见身份不重复发布状态。该算法依赖轮次块普通流布局不相互覆盖。已复用同一不可变加载集合的分支及工具索引，元数据补读不重复解析相同 ToolCall 集合，旧集合由弱引用释放。当前工具分组位置只计算一次，每组最后文本查找不越过本组边界；待办和最新 User 定位不随纯文本流式帧重算，展示投影复用已校验消息，不再递归校验整批历史。本项尚无运行性能证据。
- 工具持久展示：现代流不重复发送完整工具结束结果，Desktop 按 tool.created/input_committed/result_committed 登记正文读取。新增最多 32 个内部 ID 的调用元数据及固定正文定位批量接口，同读视图返回水位；未完成集合按既有 finished_at 条件索引分页，不扫描全部 Run 调用。客户端元数据读取与正文、源帧独立，队列限制 512 个身份/1 MiB，去重水位窗口最多 4,096 个身份；读取期间有更新时按新水位补读，新快照丢弃旧代结果。重连补齐活动 Run 的未完成调用及必要父链，Custom 正文核对 Session/Run/消息/调用内部身份后投影，分叉继承不获得新控制事实；历史补页也接元数据查询。子结果保存 Pi 实测 durationMs，恢复结果缺失时不推断。历史页首身份独立保存，额外工具正文不改变分页相邻校验。Store、渲染行、展开状态、子树及待办定位均使用 Session/Assistant/toolCallId 组合键，孤立结果和参数预览使用独立展示身份；根结果仅匹配最近 Assistant 的同名未匹配声明，不扫描更早批次。现代工具进度携带明确 messageId 和内部调用 ID。图片卡片时间取其明确 User，不再按裸调用 ID 搜索任意 Assistant；文件操作去重包含目标 Assistant。已加载正文的视图重建仍需投影成本，长调用树、迟到读取及跨页矩阵待运行验证。

存储初始化直接应用当前 DDL；旧会话、工具、附件和配置的数据转换入口及辅助模块已删除，不自动归档或清空已有数据。

新建、恢复及 fork 使用内存 SessionManager；旧会话扫描、升级凭据和数据转换辅助源码已删除。Pi 上游格式文档保留为第三方参考。

后续必须完成：产品快照投影前的整体预算、图片投影的总量约束及未保存编辑草稿的范围、大调用详情、加载 Host 及跨投影的共享预算、前端当前完整文本、长动态尾部及已加载历史范围约束、随实现同步现行文档，以及最终静态检查。运行时 JSONL 来源及说明已完成上述静态清理，删除旧文件后的真实运行矩阵仍待验证。现代工具开始/进度已在序列化前独立投影，省略重复参数并限制预览范围；共享产品投影的构建预算与重连行为仍需完成和验证。同步 SQLite 提交和锁等待仍可能阻塞事件循环，不能仅凭 1 秒合并保证页面无停顿。SSE 连接/断线/慢客户端、启动恢复、普通取消原子收尾与分支矩阵、附件及超长回复跨不同展示范围的分页成本仍需实际运行验证。当前中间代码不构成可发布的切换版本，S1–S25 的完整验收尚未成立。

本阶段已完成变更范围的格式检查、全工作区 lint、类型检查（17 个任务）及构建（10 个任务）。全仓格式检查另有未改动的 `apps/desktop/scripts/build-windows.mjs` 格式差异，未混入本次修改。未执行自动化测试、实际数据库迁移、模型或工具调用、浏览器及性能验证；上述静态结果不证明运行时验收完成。

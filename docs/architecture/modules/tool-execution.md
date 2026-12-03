# Tool Execution

`@meerkat/tool-execution` 提供 Pi-native Tool、descriptor、权限决策，以及 Backend 注入的分发门禁、取消和子调用收尾契约。它不拥有 Session 生命周期、数据库、SSE 或页面消息。运行时存储按 [Session Runtime Spec](../session-runtime-storage-spec.md) 实施，完整传输与客户端切换仍在进行。

基础工具在 `AgentSession` 创建前登记；Pi MCP 扩展随后通过执行层的 `registerTool()` 动态登记或替换工具，更新 schema 指纹与权限描述。Pi 负责参数 schema 校验和工具调度，Meerkat 的 Extension Hook 决定 allow/ask/deny。人工审批请求和决定保存在 `tool_approval`；执行许可绑定当前 Host 的等待对象，配置、工具或 Host 变化会使其失效，持久批准不能跨重启恢复许可。

执行层同时接收 Meerkat 自定义工具和 Pi 原生 `ToolDefinition`。原生定义通过 `createRegisteredToolDefinition()` 注册，参数 schema、输出 schema、四个布尔 annotations 提示、参数预处理、执行模式、运行时上下文、提示词元数据和原生 `AgentToolResult` 均保持不变；Meerkat 只在外层增加权限和工具执行登记。`ToolOptions → Tool → RegisteredToolDefinition` 同样透传 `outputSchema` 与 annotations；输出 schema 描述成功结果中的 `structuredContent`，与模型可见正文独立。annotations 不作为审批依据。MCP 桥接保留 Pi 的 exposure、namespace 与 reachesTools，只替换 execute 为执行层包装。原生搜索工具顺序执行，避免首次连接审批与动态注册并发重复。

自定义工具同步、异步或流式返回 Pi `AgentToolResult`。`content` 是模型收到、Desktop 默认展示的业务结果和必要异常说明；`details` 保留程序使用的结构化结果及执行元数据。工具负责生成正文，执行层直接透传内容块和可选结果字段，不再把整个对象自动序列化为正文。流式产出为累计快照，最后一次产出是最终结果；未产出结果属于工具契约错误。

完整 Assistant 提交时登记真实根调用，子调用在显式嵌套开始边界登记。实际输入在审批和分发前固定，`tool_invocation` 从 pending 进入等待或 running；分发门禁提交失败则不启动执行器。最终正文、调用状态、调用关联事件和正式附件引用在同库事务保存，根调用完成时间还包括整树临时引用清理；子调用保留自己的完成时间。正文保存在 `run_event` 的原生 Pi Entry 中，调用表不复制输入或结果。工具版本、Schema 指纹仅用于注册及当前定义比较。

原生 MCP 工具通过注册元数据 `resultSource: "mcp"` 标记，Backend 最终处理将有效结构化结果副本保存为 `details.meerkatMcpResult = { version: 1, result: ... }`，经附件捕获后写入 Pi 合法的 details 字段；其他工具沿用自身 details 契约。实时 `structuredContent` 不被附件引用副本替换。

子调用使用同一权限与执行服务，Host 通过 `resolveToolCallIdentity` 提供 `messageId` 和运行时父/根 ToolCall ID；嵌套调用继承根调用的消息。Backend 将明确父身份映射为 `parent_invocation_id`，拒绝缺失、已结束或跨会话、Run、消息的父调用。运行时父/根调用缓存负责等待子调用收尾、传播失败和取消，包内不持有 Pi Session。

Backend 在 Pi 嵌套执行结束边界将子输入和结果保存为不进入模型上下文的 Custom Entry，结果提交成功后才交回脚本。持久化失败封锁 Host，并在脚本 await 边界阻止继续调用。子调用不制造独立模型 ToolResult 消息；正式关联通过 tool.created、可选 tool.input_committed、tool.result_committed 定点读取，不扫描历史消息。恢复查询从未完成根调用向下加载全部后代，包含已完成子调用；有界摘要不截断恢复或清理范围。

稳定调用身份为 `sessionId + messageId + toolCallId`；`messageId` 是原始 Assistant Entry ID。数据库使用 `tool_invocation.event_id` 外键关联同 Session/Run 的原始 Assistant `run_event.id`，子调用继承同一事件，协议消息身份由其正文提取。执行登记不提供 exactly-once，也不恢复旧批准。已分发但没有最终结果的调用保守标记 unknown，未分发项为 not_started。图片批次通过 Pi executeTool 调用独立 generate_image 子工具，以已提交子结果汇总恢复，不建立新检查点表或列。

根调用收尾在同一事务内先按主键读取根，再用 SQL 聚合校验整棵子树的归属、子调用结束及已提交结果关联，避免向 Host 返回全部后代 DTO。临时附件 owner 仍通过父调用及 owner 索引完整清理，不能通过分页截断收尾；已收尾根的幂等请求直接返回，不再次递归查询后代。

当前版本仅创建当前工具调用结构，不提供旧 `tool_execution`、图片检查点和历史调用的数据转换或详情兼容入口。

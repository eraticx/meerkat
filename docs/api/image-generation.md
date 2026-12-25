# 图片生成与再创作

聊天图片创作通过 Pi `1.11.0` 的 `ImageModel`、自定义 Provider 注册和 `ModelRuntime.generateImages()` 执行，使用既有 Session、工具权限、HTTP/SSE 和附件存储。`@meerkat/model-providers` 按显式配置选择 Agnes 或 OpenAI 适配器。设置、画布和聊天共用适配器提供的模型规格与调用校验。

## 配置与界面

- 在设置中添加图片类型的提供商，选择图片服务商，填写 API 根地址和所需的 API Key。也可填写完整的 Images 接口地址，执行器会按所用操作拼接一次端点路径。
- 在 OpenAI 提供商下填写服务商提供的模型 ID，适配器按实际 ID 确定本地规格。在 Agnes 提供商下选择内置模型或为代理模型关联规格。创作目录列出已启用的提供商及其已启用且有有效能力的图片模型。详见[模型提供商 API](model-providers.md)。
- 所有会话统一使用聊天模型与图片工具链路：用户在普通输入框的“＋”菜单中选择“制作图片”，发送时提交冻结的 `imageRequest`，聊天模型结合上下文组织描述并调用 `generate_images`，工具调用用户选定的图片模型。普通图片工具也支持完整参数独立调用；创作入口提供默认值和本次请求约束。
- 新建 Session 只接受聊天模型。创作请求只接受普通工作模式。
- Desktop 在同一输入框中提供可取消的“图片”标签、独立图片模型、比例、1–4 张串行生成及风格选择；结果卡片嵌入对应对话轮次，支持原图预览/导出、再生成、明确失败项重试和停止等待。聊天与图片模型分别保存，图片编辑来源不复用未提交的聊天附件。
- “创意工坊”按需打开右侧抽屉，集中展示风格、数量和灵感词包。点击已选风格可取消；“恢复默认”重置风格、数量和比例，保留描述及模型。词包只追加描述，不启动生成，也不承诺词包中描述的实际分辨率。
- 提交中或提交状态未确认时，工坊的风格、数量、恢复默认和词包操作禁用；正在执行的请求与显式重提继续使用冻结内容。
- Agent 根据意图、来源及有效模型能力选择文生图、参考生成或图片编辑。「修改图片」入口要求工具使用 `image-edit` 并保留所选来源，适配器负责解析对应接口。上传来源时可按意图选择模型支持的参考生成或编辑。
- 聊天比例及分辨率档位以所选模型目录为准，省略时采用适配器或供应商默认规格。比例被拒绝或实际尺寸不符时保留诊断与原图。用户可改用默认比例重试明确失败项，聊天采用请求模型的默认清晰度。视频画布可选择已配置的像素尺寸，并为支持的 GPT Image 型号指定清晰度。 [画布输出规格](video-canvas.md#输出规格)
- 生成输出上限为每张 24 MiB、8000 万像素，格式为 PNG/JPEG/WebP/GIF；原图保存前校验 base64、容器完整性、编码尺寸与容量，PNG 额外校验分块 CRC。保存不依赖 Pi 预览解码器，预览处理失败不撤销已保存原图；容器校验不承诺所有渲染器都支持其像素编码。校验失败不静默缩放。模型和供应商可能施加更低限制。参考图输入上限为每张 20 MiB。

| 适配器 | 请求端点与编码                                                                                                                                                       | 输出设置                                                      |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Agnes  | 文生图、参考生成和编辑均使用 `/images/generations` JSON。文生图传 `return_base64: true`，带图操作传 `extra_body.image` 和 `extra_body.response_format: "b64_json"`。 | `size` 使用 1K–4K 档位，默认 1K。显式比例写入 `ratio`。       |
| OpenAI | 文生图使用 `/images/generations` JSON。带图使用 `image-edit` 调用 `/images/edits` Multipart。DALL·E 3 仅支持文生图。DALL·E 2 编辑须传一张小于 4 MiB 的正方形 PNG。   | 显式比例按模型规格映射为像素 `size`，省略时采用上游默认尺寸。 |

公共执行器按适配器返回的路径和编码发送请求，每个计划项最多提交一次生成 POST，失败或未知结果由用户明确处理。响应支持 `data[].b64_json` 和 `data[].url`，URL 图片通过独立的无凭证请求限时、限量下载。详见 [OpenAI Images 协议](https://developers.openai.com/api/reference/resources/images/methods/generate)和 [Agnes Image 文档](https://www.agnes-ai.com/zh-Hans/docs/agnes-image-25-flash)。

## 请求与读取

```text
GET  /api/image-models
POST /api/sessions/:sessionId/prompt
POST /api/sessions/:sessionId/replace
GET  /api/sessions/:sessionId/image-requests/:requestId
POST /api/sessions/:sessionId/abort
```

模型目录响应为 `{ models }`，包含配置 Provider ID、图片模型 ID、`imageCapabilities`、参数列表与大小/数量上限，不包含凭证。图片 prompt 在 `{ message, attachmentIds? }` 上增加 `imageRequest`，字段以 [Protocol schema](../../packages/protocol/src/image-generation.ts) 为准：

| 字段                                    | 约束                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------- |
| `version`、`requestId`                  | 新提交版本为 `1`；每次新创作使用新的 32 位紧凑 UUID，重提必须保留原 ID 和完整冻结内容 |
| `operation`                             | `text-to-image`、`image-to-image` 或 `image-edit`，与所选适配器共同决定请求接口       |
| `providerId`、`modelId`                 | 已配置的 Provider UUID 与 Pi 图片模型 ID，不是对话模型 ID                             |
| `count`                                 | 1–4，表示计划 Pi 调用项数；一次调用可能返回多张，实际数量单独记录                     |
| `stylePreset`                           | 可选 `cyberpunk/cinematic/anime/3d/photographic/retro` 提示词模板                     |
| `aspectRatio`、`resolution`、`quality`  | 比例和档位以目录为准，省略时使用默认值。质量参数当前拒绝                              |
| `sourceAttachmentId`                    | 图生图与编辑必须有来源，文生图禁止；来源须属于当前分支或本次上传                      |
| `originalRequestId`、`retryItemIndices` | 再生成/重试关联；仅允许重试没有已保存图片的明确失败项，数量须匹配                     |
| `replacesUserEntryId`                   | 替换当前分支最后一条图片请求时使用，匹配 `/replace` 的 `entryId`，使用新请求 ID       |
| `operationConstraint`                   | 可选 `image-edit`；明确修改入口设置后，Agent 不得改成其他操作                         |

冻结参数由 Backend 消费。聊天模型结合对话上下文整理画面描述，创作入口将所选模型、数量、来源和风格约束合并为审批前固定的实际输入；普通工具调用也可直接提供参数。父工具通过 Pi executeTool 串行调用 generate_image，每个子调用通过 Pi `ModelRuntime.generateImages()` 请求图片模型。模型未调用工具时显示未生成状态，不静默补调。再生成沿用历史实际提示词与风格，不重复追加风格模板、不读取当前面板，也不承诺像素一致。重试保留旧结果，只接受尚无已保存图片的明确失败项。

再生成、重试和有结果快照的消息替换会比较当前调用与原 v1 快照的服务商、协议、已保存的规格关联及输出参数。失败项改用默认比例时，Agnes 保留原档位，OpenAI 省略由显式比例换算的尺寸。历史图片卡片按 v1 快照读取已知的原生尺寸规格。

达到持久化接收边界后返回 `202 { requestId, userEntryId, intentEntryId, run }`，run 是已提交问答的 Handle。执行继续由 Host 持有。同 ID 同内容返回原接收身份及当前已存 Run Handle，检查先于 busy、配置与附件校验；不同内容返回冲突。`steer/follow-up` 不接受图片请求，图片执行期间也不接受队列消息。

按 ID 读取返回 `200 { request }`，可读当前分支之外的请求，不启动模型工作。snapshot/state/history 的 `imageRequests` 提供同一产品投影：接收/执行状态、固定原因、intent/User/ToolResult Entry 关联、分支归属、冻结请求、最终结果和逐项状态。未产生的 Entry 和结果为 `null`；存在 `resultReference` 时表示最终结果已经提交、尚未加载，不能将 `result: null` 或空 `items` 解释为未生成。`summary` 区分计划调用数、实际保存图片数和各项状态计数；数量不符时保留结果并显示部分完成。当前分支归属由 `onCurrentBranch` 表示，不返回旧请求被谁替换的反向状态；`unavailableAttachmentIds` 表示原图文件不可用，不改写历史生成事实。

活动批次的公开状态可返回 `invocationReference`，与最终 `resultReference` 互斥。它包含父调用及固定输入引用、按创建事件 seq 排序的至多 4 个子调用和已提交结果引用，`items` 为有序状态预览、`summary` 为真实计数；预览中空图片数组表示详情尚未加载。Backend 刷新状态不读取这些正文；LocalClient 的 `ImageInvocationReader` 单独补读固定输入和缺失子结果，校验命名空间、冻结参数及计数。Desktop 在距可见范围 400px 内启动读取，已有图片保留，状态更新不重新读取，新结果只补缺失项；已提交但未加载的项明确显示加载结果。每批读取器仅保留一份输入和最多 4 个解码子项，卸载时释放，与最终图片及显式历史动作共用一个在途任务和最多 64 个等待任务。该引用不提供执行或恢复许可，不构成图片 DTO 或前端总内存上限。

未加载 Host 的详情和历史窗口直接读取 SQLite，并复用同一图片状态投影。接收记录先按请求索引选择最新本地状态和每组身份的首个消费事实；本地 intent 只读取该状态指向的尝试，继承 intent 继续保留，结束事实每个 User 只读取首条。替换 intent 与直接 User 在同一身份查询中关联，不逐 intent 补查。本地消费必须有正式 tool_invocation，按内部调用 ID 和事件类型定位固定输入及最终结果，再按 entryId 精确读取正文；缺失调用或身份不符返回一致性错误，不回退扫描消息。新格式 fork 只复制原生事实，不复制旧调用控制；在目标会话内沿消费记录的必要祖先找到明确 Assistant。其原生声明区分根调用与嵌套调用，嵌套输入从同一前缀按完整 Custom 身份定位；结果只在该 Assistant 合法尾部消歧后读取。不依赖源会话继续存在，也不授予历史调用执行权限。

冷态工具声明只读取指定 Assistant 的目标 ToolCall 内容块，祖先定位仅返回身份；先查询内容位置、长度及工具名匹配并检测重复调用 ID，选中块计入图片窗口共享的 8 MiB 预算后才取正文，同一读视图复用已解析块。周边文本、思考及无关调用不进入 JavaScript，完整原生记录不变。嵌套 generate_images 的固定输入和最终结果读取通用 Custom Entry，核对原始 Session、Run、内部调用、根 Assistant 和 toolCallId；最终结果先读取标量身份及计数，大正文返回精确引用。SQLite 仍需解析命中的 JSON，必要结构查询成本随范围增长，不能视为恒定成本。

同一次冷态详情或历史/快照图片窗口的全部正文选择共用累计 8 MiB 原始 JSON 预算，每批最多 64 条；先读取物理 ID 和 UTF-8 长度，允许后才将完整 JSON 返回 JavaScript。已读 Entry 仅在本次读取中复用，其余正文超限返回 STORAGE_BACKPRESSURE；最终结果按下述规则返回引用，不因结果过大丢失卡片。结构导航不读取消息正文，选定用户的祖先证明复用已验证前缀，结果一次分派到用户/来源/工具身份映射，产品读取不再逐用户筛选全部结果。原始字节预算不限制 SQL 元数据分组、结构证明、DTO 克隆或加载 Host 的完整上下文；继承尝试及结构元数据的数量限制和其余载荷的超限续读仍需完成；运行中输入/子结果已通过上述引用单独补读。文件可用性在本次窗口内复用。已保存终态 Run 但没有图片结果/结束标记时，页面按 Run 的停止或完成原因投影，不补造 Entry 或执行结果。

最终结果单条原始 JSON 大于 16 KiB，或本次图片窗口累计最终结果正文超过 512 KiB 时，返回 `resultReference: { entry: { sessionId, id, parentId, recordId, byteLength }, format, toolName }`；format 为根调用的 `image-batch-v1` 或嵌套调用的 `image-custom-batch-v1`；后者额外携带原始 `identity`，目标会话中的 Entry 位置不改写来源调用身份。`phase` 和 `summary` 仍来自已提交结果，Backend 不先解析大结果再丢弃；被引用结果暂不探测全部附件，`request` 仍是当前已知入口/声明参数，补读后以 canonical 结果的冻结参数为准。LocalClient 的 `getImageRequest()` 保留引用并快速返回状态；需要完整结果时显式调用 `resolveImageRequestResult()`，通过既有 Entry 分片读取并核对 Session/Entry/record、父关系、长度、工具调用、来源、请求身份和计数。v1 卡片投影使用保存的输入，不读取当前模型设置。Desktop 在卡片接近可见范围时加载，卡片与消息替换共用一个在途补读及最多 64 个等待任务，取消立即移除等待，引用变化或卸载中止旧读取；消息替换在补读期间导航、分支或活动变化后不提交。实际图片读取失败会显示不可用并禁用图片操作。此范围不限制完整结果在客户端解析时的内存或已加载历史总量，SQLite JSON 计数及结构查询的成本仍需运行测量。

Backend 在开放 HTTP 前恢复活动图片 Run：缺少工具执行结果时，先修复工具及必要未调用结论，再结束 Run；每个请求的修复与原导航叶子同批提交。尚无 Run 的 receiving 留待会话 Host 首次加载时沿原生接收、intent/User 及指纹对账；缺少原始输入时保存 not_accepted，保留来源预留，用户可显式重提同 ID、同冻结内容，不自动创建问答或重新生成图片。源码尚未进行崩溃/重启运行验证。

Desktop 根据投影展示卡片，不从文本、流结束或缺少 ToolResult 猜测结果。响应丢失时先按同 ID 查询，用户可显式重提同一冻结请求；客户端不自动重发 POST 或换新 ID。

Backend 加载会话时建立图片请求、用户及图片工具声明的 Entry 关联索引，后续追加只更新受影响的关联。按 ID 查询、重试、替换与执行校验直接定位目标请求；接收失败仅对账该请求，Host 首次加载仍核对完整历史，收尾覆盖全部未终结请求。已终结请求的详细投影最多缓存 20 条，淘汰不影响 SQLite 中的接收和调用事实。snapshot 只投影初始历史页关联的请求，state 只检查最近最多 104 个祖先和活动请求，history 在已有 Host 时补充该页投影；不先解析全部请求再过滤。客户端按 `(originSessionId, requestId)` 合并状态和历史窗口，重连 snapshot 重新建立窗口。初始/显式读取检查本窗口内联结果的原图文件，同一响应内共享附件只检查一次；被引用结果由实际图片读取确认可用性；轻量状态复用已知可用性。图片父子调用的关联和正文批量读取，同批共享 Entry 及 ToolCall 映射只解析一次。

## 状态与错误

| `phase`                                        | 依据与行为                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `receiving/not_accepted/inconsistent`          | 接收中/没有目标 User Entry/历史身份冲突；仅 not_accepted 可显式重提同 ID                          |
| `accepted/running`                             | 已持久化接受；运行时显示生成/保存阶段及真实已用时间                                               |
| `succeeded/partial/failed/unknown/not_started` | 来自最终 ToolResult，逐项保留成功、明确失败、未知和未开始                                         |
| `not_generated`                                | `NO_TOOL_CALL` 表示本轮未调用图片工具，不自动补发请求                                             |
| `interrupted`                                  | `BACKEND_RESTARTED/MODEL_FAILED_BEFORE_TOOL`；分叉继承的未完成请求为 `FORK_INHERITED`，只展示历史 |
| `failed` 且 `TOOL_NOT_EXECUTED`                | 工具未执行或未通过校验/授权，不制造生图 ToolResult                                                |
| `stopped`                                      | 持久化停止意图和终结事实，保留成功图片，不推断供应商取消或未计费                                  |

| 情况                          | HTTP / 错误码                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| 缺少 ID、参数不支持或错误替换 | `400 INVALID_REQUEST`                                                                |
| 同 ID 不同内容                | `409 IMAGE_REQUEST_CONFLICT`                                                         |
| 接收关联不一致                | 查询为 `200` 状态；提交为 `409 IMAGE_REQUEST_INCONSISTENT`                           |
| 新请求遇到忙碌 Session        | `409 SESSION_BUSY`；已接受重复请求仍返回原 `202`                                     |
| 同进程仍在接收                | 等待同一 Promise，30 秒期限后 `503 IMAGE_REQUEST_RECEIVING`，保留原 ID 查证          |
| 确认没有接受的接收失败        | `503 IMAGE_REQUEST_NOT_ACCEPTED`，查询可读 not_accepted                              |
| 请求/模型/附件/Session 不存在 | `404 IMAGE_REQUEST_NOT_FOUND/MODEL_NOT_FOUND/ATTACHMENT_NOT_FOUND/SESSION_NOT_FOUND` |
| 存储失败且不能立即确认        | `500 INTERNAL_ERROR`，重载对账后查询，禁止自动换 ID 补偿                             |

已返回 `202` 后的失败通过状态/结果表达。`INVALID_IMAGE` 表示返回图片未通过格式、容器、尺寸或容量校验；`SAVE_FAILED` 表示原图文件或附件索引保存失败。日志仅记录固定的 validation/storage 阶段、校验原因、系统错误码及请求/项关联，不记录图片、用户描述、私有路径或供应商响应。供应商原始响应、凭证和内部错误文本不传给 Desktop。

逐项结果可选 `failure: { stage, code, httpStatus? }`，诊断可用时提供该字段。`stage` 区分 request（生成接口请求）、response（结果读取）、download（返回图片 URL 下载）、validation（图片校验）和 storage（本地保存）；`code` 使用 Protocol 定义的固定错误码，`httpStatus` 对应失败阶段，下载错误不使用生成接口的状态码。适配器通过执行作用域内的失败回调提供诊断，仍返回 Pi 标准图片结果；Backend 将安全诊断持久化并记录阶段、固定错误码、相关 HTTP 状态和耗时，Desktop 展示对应中文原因。成功响应解析失败、超时或下载失败仍保留 `unknown`，不据此推断供应商是否生成或计费，也不自动重放；明确的生成接口拒绝仍按原有规则标记失败。

## 持久化与定位

图片请求、工具执行结果及结果引用统一从 v1 开始，仅支持当前安装基线，不转换开发阶段的历史格式。`generate_images` 必须提供 `prompt` 与 `operation`；消费记录必须具有内部调用身份及本地调用。卡片 DTO 使用 `ImageResult` 的 v1 展示形状，由已保存的固定输入及工具结果派生。

SQLite 的 `run_event` 保存完整 Pi Entry、请求控制事实和工具结果；`custom.image.request.reception` 保存页面请求身份、指纹、接收尝试、Entry/调用关联及停止意图。Backend 首次加载原生树建立轻量关联索引，后续追加增量维护；分叉继承的记录不提供新执行许可。正常运行不使用 JSONL、旧 tool_execution 或图片检查点列，完整切换进度见 [Runtime Spec](../architecture/session-runtime-storage-spec.md#163-实施进度)。

接收顺序为 `receiving → manifest（有图片时）→ intent → user → accepted`。附件捕获在 intent 后通过 Pi 公共 API 追加唯一直接子 User Entry，文件先归入会话目录，接受事务保存正文、Run 及接收事实，成功后才返回 `202` 并允许模型分发；quote 元数据不穿插 intent/user，失败不能仅凭预留推断已接受。

Host 加载或写入失败重载时核对接收事实：直接子、尝试与指纹一致才可修复；缺少 User Entry 则未接受，多个候选、身份冲突或 accepted 缺关联则 inconsistent，不自动覆盖。图片投影先按历史窗口选择请求身份；已加载 Host 按来源及调用身份增量索引结果，祖先匹配复用图片 User 链，保留跨普通 User 的历史语义，不逐次构造完整分支。查询位置缓存最多 20 个请求、每请求 256 个查询，淘汰后可按持久历史重建。该限制不等同于整个图片 DTO 或 Host 的总量预算，最终及运行中结果已接通引用补读，全部图片 DTO 和产品快照的总量预算仍待完成。

父输入、入口消费及实际调用身份在审批和供应商请求前固定。generate_images 只编排，逐项通过 Pi executeTool 调用独立 generate_image；每个子调用分别授权、提交 running，再发起一次供应商请求。canonical 文件先保存到会话目录，子结果及附件清单提交成功后才交回父工具并开始下一项；提交失败停止并封锁 Host，不用累计检查点替代结果。父结果引用真实子调用及结果 Entry，一次供应商响应可以包含多图。

每个生成子调用使用取消信号、600 秒总超时和 `maxRetries: 0`；请求与结果下载共享时限。HTTP 响应头和响应体等待时限为最长 360 秒的同步生成预留传输余量。Pi 当前没有公开远端续查/取消协议，未知结果不自动重放。

恢复读取固定父输入及已提交子结果，未分发项记为 not_started，已分发但没有结果的项记为 unknown。4 项请求在第 2 项中断时可汇总为成功/未知/未开始/未开始；不运行剩余项或重新执行父编排器。子结果使用不进入模型上下文的 Custom Entry，根结果仍为原生 ToolResult；根结果提交后校验整树完成；附件不按调用或 Entry 回收。没有 ToolCall 的中断或未调用工具等情况追加 `custom.image.request.end`，不制造 ToolResult。

图片替换在旧 intent 的父节点开始新分支；开始写 User Entry 后发生失败必须重载对账，不直接回退。旧请求 ID、指纹、消费与结果保留，重提旧 ID 返回原回执。续写只解释既有结果，不获得再次生图权限。分叉继承的 intent/end 不注册新执行权限；新创作使用新 ID。首条图片请求接受后沿用普通会话的辅助标题生成；重复请求不改写标题。quote 元数据位于 user 后，不穿插 intent/user。

图片状态通过 `toolIdentity` 携带嵌套调用的完整原始身份，运行中也可使用 invocationReference.parent。Desktop 按明确的根 Assistant 展示独立图片卡片，保留 Codemode 等父工具行；所在 Assistant 不在当前页时，已命中本页 User 或结果的卡片在当前窗口展示。卡片存在时，其图片子树不重复展示图片。普通文本流复用已提交的定位映射，不逐 token 扫描历史。

## canonical 与模型预览

canonical 是 Pi `generateImages().output` 图片块经 base64 解码后的字节，在工具内先校验编码和容器后保存，不额外承诺等于供应商 HTTP 原始响应字节。记录编码中的原始尺寸，保存与导出不重编码，也不依赖预览图片解码成功。上传编辑来源以已上传字节为 canonical。

工具 content 图片仍由 Pi 按当前运行时限制归一化，Meerkat finalizer 在其后捕获展示预览附件；details 始终保留 canonical。所有会话的图片工具结果统一遵循所选聊天模型的上下文限制。默认阈值为边长 2000px、base64 编码 4.5 MiB。不同字节允许两个附件，相同字节按 hash 去重。当前不假设 Pi hooks 保持逐图片顺序，不强行配对可选 modelVisible；两份引用都进入 manifest。

卡片/导出/再次编辑只取 canonical；模型上下文只 hydrate content 的模型可见引用。归一化/hook 失败只汇总已提交子结果中的 canonical，未提交的输出不能因文件存在而宣称成功。输出读取和 canonical 编辑输入不套上传 5 MiB schema。分叉从完整 manifest 重建共享引用，删除原会话不误删仍有引用的图片。

## 验证记录

以下记录保留恢复、导出和接收边界的验收目标。相关格式、lint、类型检查和构建覆盖静态约束；接口选择由本次明确操作决定，参考图输入须匹配模型能力。仓库不新增、不运行自动化测试；没有启动服务、真实生图、浏览器或手工 QA。下列各项运行验收均为**未执行：需用户单独要求手工 QA**，静态通过不代表运行路径已经验证。

| ID  | 代码走查通过的边界                                      | 授权后在开发环境进行的运行验证                                                                                 |
| --- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| V1  | 配置模型筛选、凭证、Pi 注册和最小协议适配器             | 任意兼容域名、base64/URL 响应、禁用配置和正常生成，记录错误码和结果引用                                        |
| V2  | 参数冻结、能力校验、计划/实际数量、提示词复用           | 执行中修改面板，核对原请求不变及实际图片数                                                                     |
| V3  | 查重早于 busy、唯一身份、Promise 共享、冲突拒绝         | busy 重提，核对回执与 User Entry/上游计数不增                                                                  |
| V4  | receiving/intent/user/accepted 顺序和对账               | 四个边界分别崩溃重启，核对接收状态、唯一 User Entry 和 202 边界                                                |
| V5  | 空会话、孤立 intent、重复候选和损坏历史拒绝             | 首条输入前崩溃，孤立 intent 不绑定后续普通消息                                                                 |
| V6  | 完整计划、started/结果事务、附件所有权                  | 第 2 项 started 后崩溃，成功/未知/未开始/未开始且无上游重放                                                    |
| V7  | 检查点恢复、ToolCall 批次校验、最后清理                 | 检查点提交后和 ToolResult 追加后再崩溃，每 ToolCall 一个结果                                                   |
| V8  | canonical 早于 finalizer、副本校验、hash 去重与独立上限 | 真生成 >2000px 或 base64 >4.5 MiB 图片，对比 Pi 输出/canonical/导出 hash；触发归一化后核对两份引用和单结果展示 |
| V9  | 请求终结标记、公开状态与读取，不伪造结果                | 不调用工具、工具前失败、接受后中断，核对 phase/reasonCode                                                      |
| V10 | 三项图片能力、操作与来源校验、接口路由                  | 核对 Agnes 各操作的 Generations 请求，OpenAI 的 Generations 与 Edits 请求，以及不兼容能力在付费前被拒绝        |
| V11 | 停止意图先持久化、取消传递、未知/未开始分开             | 执行期间停止，图片保留，界面不宣称上游取消                                                                     |
| V12 | 新 intent 分支替换、旧 ID 去重、续写、分叉引用          | 替换后重提旧 ID；续写不生图；分叉后删除原会话仍可读图片                                                        |
| V13 | canonical 二进制导出、文件缺失投影与拒绝                | 比较导出 hash，文件缺失提示且零上游调用                                                                        |
| V14 | 可选图片字段、普通 prompt/replace、规划与权限           | 验证普通聊天、消息编辑、规划模式和权限提示                                                                     |

崩溃验证用开发断点定位指定提交边界并终止 Backend 进程，不能用正常 stop/cancel 代替。不可靠断点或未触发归一化阈值不计为通过；需要时再设计仅开发可用的故障注入。持久化边界覆盖进程崩溃/重启，不承诺断电或介质损坏后的跨文件原子性。

运行证据仅记录请求/项/Entry 关联、状态、边界、计数、尺寸和 hash，不记录凭证、用户路径、描述、图片 base64 或供应商原始响应。迁移文件已生成，未应用到运行数据库。

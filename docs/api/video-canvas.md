# 视频画布 API

视频项目使用 `/api/projects/:projectId/video-canvas` 管理独立工作流。契约由 `@meerkat/protocol` 定义，Desktop 通过 `@meerkat/local-client` 调用；画布图片和视频的执行由 Backend 管理。

## 定义与当前媒体

- `GET /video-canvas` 读取定义和可重建的媒体、引用、执行及锁投影；不存在时返回 `CANVAS_NOT_FOUND`。
- `POST /video-canvas` 显式初始化空画布，已有定义保持原状。
- `PUT /video-canvas` 接收 `{ expectedRevision, definition }`，保存节点、引用及当前媒体来源，返回最新 `CanvasWorkflow`。

上述路径均相对于 `/api/projects/:projectId`。`CanvasWorkflow` 提供以下节点和引用投影。

| 字段                                             | 含义                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------ |
| `definition.nodes[].selectedResultId`            | 当前图片或视频的结果 ID，与 `config.content` 互斥                  |
| `currentImages`                                  | 按节点 ID 返回当前可用主图的 `VideoAsset` 元数据                   |
| `imageGroups`                                    | 按节点 ID 返回主图生成批次的 `{ executionId, model, results }`     |
| `currentVideos`                                  | 按节点 ID 返回当前可用 MP4 的 `VideoAsset` 元数据                  |
| `videoGroups`                                    | 按节点 ID 返回当前视频所属执行的 `{ executionId, model, results }` |
| `referenceImages`                                | 按引用 ID 返回当前可用的输入图或视频首帧素材                       |
| `unavailableNodeIds` / `unavailableReferenceIds` | 来源无法读取时的明确不可用标记                                     |
| `lockedNodeIds` / `lockedReferenceIds`           | 当前执行禁止编辑的业务内容和引用                                   |

`imageGroups.model` 和 `videoGroups.model` 是主图或当前视频生成时的 `CanvasModelSnapshot`；为保持画布画面整洁且图片/视频节点一致，卡片画面上不叠加模型标签，来源模型在历史面板中查看。

`imageGroups.results` 复用 `CanvasExecutionResult`，包含结果 ID、执行 ID、处理状态、时间、正文和 `asset / available` 读取投影。图片正文为素材引用 JSON；不返回图片字节。候选仍按 `createdAt, id` 稳定排序，不承诺提供商原始顺序。文件缺失或元数据不可用时，保留原结果记录并返回不可用投影，UI 仅将可用图片计入展开张数。

图片组跟随当前主图所属批次。手动选择历史图片后，图片组切换到该图片所属执行。导入素材按单张 `currentImages` 展示，当前内容为空时画布显示空节点。

图片宽高来自 `VideoAsset.width / height`。Desktop 等比计算显示尺寸，缺省宽高可在图片加载后使用自然尺寸补足；显示尺寸、叠层和展开状态不写入业务定义。

## 图片操作

画布根据显式输入图切换同一个提交按钮，两个操作共用 `generate-image` 执行。

- **生图**用于零张输入图，模型须支持 `text-to-image`。
- **编辑**用于一张及以上输入图，Backend 按引用顺序将图片和提示词一起交给所选图片模型。优先使用 `image-edit`，仅支持参考生成时使用 `image-to-image`。

输入图上限由模型目录的 `limits.maxInputImages` 给出（受本地最多 16 张和模型已知上限共同约束），超出上限或模型能力不匹配时提示并阻止提交。输入图来自显式引用，节点主图独立管理。解析旧草稿时接受并丢弃原 `operation` 字段，实际请求每次按当前输入和模型能力判断。

画布目录从图片供应商适配器读取有效能力、输出规格、默认值及输入限制。Backend 冻结本次请求规格并预检实际图片，由适配器提供端点、编码和请求体。具体映射见[图片生成](image-generation.md)。

## 视频操作

`GET /api/video-canvas/models` 的 `videoModels[].specification` 提供所选模型的 `operations`、参数格式和首帧限制。视频节点在 `config.generation` 保存提示词。`actions["generate-video"].model` 保存 `providerId` 和 `modelConfigId`，`parameters` 可保存整数秒 `durationSeconds` 及下表中的输出参数。省略时使用该模型的默认值。

| `specification.format` | 时长选项与默认值                             | 草稿输出参数                            | 首帧约束                      |
| ---------------------- | -------------------------------------------- | --------------------------------------- | ----------------------------- |
| `seconds-size`         | `durations`、`defaultDuration`               | `size` 取自 `sizes`，默认 `defaultSize` | 提交时自动适配 PNG 到目标尺寸 |
| `minimax-h3`           | `durationSeconds` 的 `min`、`max`、`default` | `resolution`、文生视频的 `aspectRatio`  | 画幅跟随首帧                  |

切换模型会重置输出参数并保留提示词和首帧。已有草稿的选项失效时，画布提示重新选择，Backend 也在提交前校验。`seconds-size` 的时长和尺寸均取自模型配置的手动列表；草稿中的 `durationSeconds` 和 `size` 须在当前模型的 `durations` 和 `sizes` 内。旧版 `/videos` 草稿的 720P、768P 或 1080P 横竖画幅可对应到固定尺寸，须在当前模型的可用范围内。768P 的 `16:9` 和 `9:16` 分别对应 `1344x768` 和 `768x1344`。无法对应的组合需重新选择。

每个视频节点可通过一项 `first-frame` 引用选择项目 PNG、历史 PNG 结果或图片节点的当前输出。仅支持首帧的模型缺图时不可提交。仅支持文生视频的模型有首帧时，用户可移除首帧或切换模型。

上传首帧使用 `POST /video-canvas/assets?nodeId=…&expectedRevision=…&fileName=…`。Backend 写入项目素材并更新首帧引用。`GET /video-canvas/assets` 列出项目图片，可用 `mediaType=image/png` 筛选。视频节点上的「发送」按钮显式提交 `generate-video`，实际模式由首帧引用决定。

执行响应中的 `metadata.videoProgress.status` 表示 `queued`、`running` 或 `downloading`。`percent` 表示进度，缺省时为 `null`。发布中的执行带有 `metadata.phase: "persisting-results"`。历史和画布状态栏以执行终态展示最终结论。[视频参数、提交与续查规则](video-generation.md)

## 输出规格

`GET /api/video-canvas/models` 的 `parameters.sizes` 返回画布可选的有序尺寸列表。模型有手动配置时使用该列表，否则继承模型内置尺寸。没有尺寸列表时沿用比例和分辨率档位。

GPT Image 画布显示「图片模型」「像素尺寸」「清晰度」。已识别的 GPT Image 型号默认提供 `1024×1024`、`1536×1024`、`1024×1536` 三组尺寸。GPT Image 2.6 Flare、Sunburst 和 `gpt-image-2.6` 另外提供 `1536×864` 和 `864×1536`。新节点默认选择首项。图片模型表单展示模型卡的尺寸列表，尺寸在画布节点中选择。

所选尺寸保存在 `config.generation.actions["generate-image"].parameters.customSize`。继承内置尺寸时，`parameters.legacySizesByAspectRatio` 用于把旧草稿中的显式比例映射到原请求宽高，例如旧的 `16:9` 仍映射为 `1536x1024`。已有像素尺寸可规范化后与列表匹配。尺寸被删除、换模型后不兼容或旧值未填完时，画布会显示原值并提示重新选择。Backend 在生图和编辑前核对所选尺寸，并按适配器规格转换参数。

- **OpenAI** 通过 `size` 发送宽高，例如 `1536x864`。GPT Image 2、2.5 和 2.6 的灵活尺寸要求宽高为 16 的倍数，单边最大 3840 像素，宽高比在 1:3 到 3:1 之间，总像素数在 655,360 到 8,294,400 之间。固定尺寸模型只接受已知规格。未知兼容模型以配置尺寸作为请求值，受本地 8000 万像素上限和上游服务实际能力约束。 [OpenAI 尺寸规格](https://developers.openai.com/api/docs/guides/image-generation#size-and-quality-options)
- **Agnes** 接受本地规格中比例与 1K–4K 档位对应的宽高，并转换为 `ratio` 和 `size`。例如 `1312x736` 对应 `16:9` 与 `1K`。

清晰度与像素尺寸独立。画布目录通过 `parameters.qualities` 提供可选值，通过 `parameters.defaults.quality` 提供默认值。GPT Image 支持 `auto`、`low`、`medium`、`high`。GPT Image 2.5 和 2.6 的 Flare、Sunburst 还支持 `xhigh` 和 `max`，`gpt-image-2.6` 继承同一组选项。画布将所选值保存为 `config.generation.actions["generate-image"].parameters.quality`。省略时使用 `auto`。生图和编辑都会传递该模型校验后的 `quality`。 [OpenAI 清晰度规格](https://developers.openai.com/api/docs/guides/image-generation#size-and-quality-options)

画布按返回图片的实际宽高展示结果。

## 生成结果与当前媒体

`POST /video-canvas/executions` 接收已经持久化的执行身份、节点、`action` 和预期定义版本。Backend 接收新执行前按该版本解析操作，并校验模型、规格和实际输入。`GET /video-canvas/executions` 按节点、`action` 和稳定游标分页，`GET /video-canvas/executions/:executionId` 查询原记录。

旧版画布约束拒绝 `generate-video` 时，提交返回 `409 CANVAS_SCHEMA_OUTDATED`。Desktop 清除这次被拒绝提交的待确认状态，并显示数据库错误。包含 `0004_canvas_video_generation` 的 Backend 在启动时应用迁移。传输失败等接收结果未知的提交保留原身份。自动查询仅依据成功返回的执行回执更新待确认状态。

每轮 `generate-image` 结果处理结束时，Backend 自动将稳定列表中的首张已发布图片设为主图；重新生成也执行同一规则。选定结果写入 `selectedResultId` 并清空 `config.content`，与最后一份结果终态、执行收口及定义版本递增处于同一事务。正常发布和重启文件对账共用该逻辑。

生成期间保留旧主图；没有可用结果时保持原内容。部分图片可用时可以更新主图，执行本身的失败或未知结论仍保留。重复收口不会撤销后续手动选择；已结束观察的迟到结果只进入原历史，不覆盖当前图片，也不恢复已删除节点。

每轮 `generate-video` 发布 MP4 成功后，Backend 将其设为当前视频。视频正文同样是 `{ "assetId": "…" }`。等待期间和失败时可继续播放上一次结果。节点和历史提供播放、进度跳转和下载，历史还可将该节点的旧结果设为当前视频。

用户在画布或历史侧栏选择当前图片或视频时，通过定义保存设置相应 `selectedResultId`。Backend 仍校验节点归属、action、候选发布状态、实际素材、预期版本及业务锁。主图变化影响下游下次执行读取的当前输出，不自动执行下游。

Desktop 对可证明由首次收口产生的当前媒体更新进行有限三方合并，保留其他未保存编辑；同一内容来源的本地修改或其他服务端定义变更继续报告冲突。在途保存恰遇自动更新时，可合并后重新保存一次；该本地保存重试不重新提交模型调用。

## 布局与素材

`GET /video-canvas/layout` 和 `PUT /video-canvas/layout` 使用独立布局版本，仅保存节点坐标与分组（解析旧布局文件时接受并丢弃原 `viewport` 字段），可在执行期间调整。视口平移、缩放与图片组展开状态仅保留于当前页面、不触发保存；重新进入已有节点的项目时默认居中适配视图，图片组在新批次或重新进入项目时默认收起。

`GET /video-canvas/assets/:assetId` 读取项目图片或 MP4。视频响应提供 `Accept-Ranges: bytes`，支持单段区间、开放末尾区间及文件尾部区间。有效区间返回 `206` 和 `Content-Range`，多段或不可满足区间返回 `416`。`download=1` 触发附件响应。原生媒体元素通过本地 `access_token` 查询参数鉴权，普通 API 调用使用 Backend 会话凭证。

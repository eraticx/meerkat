# Meerkat 文档

目录约定：

- `project/`：产品概览与功能规格。
- `architecture/`：技术架构、模块边界与设计决策。
- `release/`：桌面端打包与发行流程。

| 文档                                                                               | 内容                                      |
| ---------------------------------------------------------------------------------- | ----------------------------------------- |
| [项目概览](project/overview.md)                                                    | 产品、模块和数据所有权                    |
| [桌面发行](release/desktop-distribution.md)                                        | macOS/Windows 打包、交叉构建与自动发版    |
| [图片生成与再创作](api/image-generation.md)                                        | Pi 接入、请求/结果、恢复与验证记录        |
| [视频生成](api/video-generation.md)                                                | 视频模型配置、任务续查及 MP4 发布         |
| [视频画布](api/video-canvas.md)                                                    | 图片和视频节点、执行历史与播放            |
| [系统架构](architecture/system-architecture.md)                                    | Pi SessionHost、数据流与依赖边界          |
| [Session、Run 与工具调用持久化 Spec](architecture/session-runtime-storage-spec.md) | SQLite 会话、调用控制、事件回放与迁移目标 |
| [API](api/README.md)                                                               | Backend HTTP/SSE 入口                     |
| [Trace 与 OpenTelemetry](architecture/tracing.md)                                  | 标准采集、独立存储与产品统计              |
| [Backend 运行日志](architecture/runtime-logging.md)                                | 失败诊断、文件轮转与 Desktop 降级提示     |
| [数据库](database-schema.md)                                                       | SQLite 控制面与 Trace 表                  |
| [开发规范](../AGENTS.md)                                                           | 开发约定、执行约束与验证要求              |
| [Pi 官方文档快照](pi/README.md)                                                    | 锁定版本的本地可索引文档                  |

模块文档位于 [architecture/modules](architecture/modules)。当前产品统一使用 Session；旧 Conversation/Run 架构不再是有效实现参考。

Session、Run 与工具调用持久化 Spec 描述拟实施的存储与执行控制模型；现行 API 和数据库文档仍以当前实现为准。

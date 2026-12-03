# Backend API

Backend 在 loopback HTTP 上提供 JSON、二进制附件和 Session SSE。开发环境默认不认证；正式桌面发行使用 Tauri 生成的临时 Bearer Token。

## 资源

- [Session API](sessions.md)
- [模型 Provider](model-providers.md)
- [长会话压缩设置](session-compaction-settings.md)
- [MCP 服务](mcp-servers.md)
- [命令权限](permissions.md)
- [项目与附件](workspace.md)
- [斜杠目录](slash-commands.md)
- [计划模式](planning.md)
- [图片生成与再创作](image-generation.md)
- [视频生成](video-generation.md)
- [视频画布](video-canvas.md)

Session 原生内容和运行时事实保存在 SQLite。持久 SSE 先发送当前快照，再按 Session 记录 ID 或 Run seq 回放已提交事件；即时预览不推进持久游标，断线不会取消当前 Pi operation，进程退出可能丢失尚未提交的预览。协议和切换进度见 [Session API](sessions.md) 与 [Runtime Spec](../architecture/session-runtime-storage-spec.md#163-实施进度)。

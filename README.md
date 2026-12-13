# Meerkat

Meerkat 是基于 Pi `1.8.0` 的本地桌面 Coding Agent。React/Tauri Desktop 通过 loopback HTTP/SSE 连接本地 TypeScript Backend；Backend 直接托管 Pi `AgentSession`，Pi JSONL 是会话内容的唯一事实源。

## Workspace

```text
apps/backend              Pi SessionHost、HTTP/SSE、SQLite 控制面
apps/desktop              React/Tauri 桌面界面
apps/cli                  Session 命令行客户端
packages/protocol         Desktop/Backend 公共 wire schema
packages/local-client     Session HTTP/SSE 客户端
packages/tool-execution   Pi Tool、权限和 effect/outbox 契约
packages/agent-tools      内置工具
packages/model-providers  Pi 模型适配
packages/mcp-client       MCP 连接和 Pi Tool 适配
```

## Development

要求 Node.js 24 和 pnpm 11.10。桌面开发和打包使用 `rust-toolchain.toml` 固定的 Rust 1.100.1。安装依赖后，从仓库根目录启动桌面开发环境：

```bash
pnpm install
pnpm tauri:dev
```

也可以单独运行 Web 开发界面：

```bash
pnpm --filter @meerkat/desktop dev
```

默认端口均绑定 `127.0.0.1`：

| 服务      | 开发环境 | 正式应用             |
| --------- | -------- | -------------------- |
| 前端 Vite | `16760`  | 无，直接加载打包资源 |
| Backend   | `16767`  | `16769`              |

CLI 默认连接开发 Backend 的 `http://127.0.0.1:16767`。独立启动 Backend 可通过 `MEERKAT_BACKEND_PORT` 覆盖端口，Web 开发界面可通过 `VITE_MEERKAT_BACKEND_URL` 指向对应地址。正式桌面应用固定使用 `16769`；端口被占用时启动失败。

本地开发数据写入 `~/.meerkat-dev`，正式数据写入 `~/.meerkat`。Provider 凭证、MCP Header 和用户数据不得写入仓库。

### 本地 Mock

`pnpm tauri:dev` 默认启动本地 HTTPS Mock，并为 Backend 开发进程配置信任证书。Mock 需要支持 `-addext` 的 `openssl`。证书生成失败或 Mock 端口被占用时，终端会提示原因，桌面开发环境继续启动。想跳过 Mock，可运行 `pnpm tauri:dev --no-mock`。

启动入口在 `mock/start.mjs`，同一端口同时提供两套视频协议：OpenAI Videos 兼容接口在 `mock/model-providers/video/openai-videos/`，MiniMax H3 V2 接口在 `mock/model-providers/video/minimax-h3/`，两者共用同一段样片。

在「设置 → 模型」新增视频提供商，使用本地 Mock 的 API Key `mock`。按下表填写 Base URL，在添加模型时选择端点。两个版本的根地址不同，请分别创建提供商。

| Base URL                     | 模型端点      | 模型 ID 与参数                                                               |
| ---------------------------- | ------------- | ---------------------------------------------------------------------------- |
| `https://127.0.0.1:16768/v1` | OpenAI Videos | 手动填写模型 ID，如 `mock-video`。可选择标准尺寸或分辨率与画幅两种参数格式。 |
| `https://127.0.0.1:16768/v2` | MiniMax H3 V2 | 选择 `MiniMax-H3`、`MiniMax-H3-Highspeed` 或 `MiniMax-H3-Lite`。             |

启用模型后，在视频画布选择该模型并提交。OpenAI Videos Mock 按[视频生成协议](docs/api/video-generation.md)检查字段组合、JSON 类型及 multipart 首帧。标准尺寸模式下，Backend 会在提交时将首帧适配到所选输出尺寸。

| 提示词首行             | 模拟响应                                      |
| ---------------------- | --------------------------------------------- |
| 普通提示词             | 排队、生成、完成，返回可播放的 MP4            |
| `[mock:rate-limit]`    | 首次查询返回 `429` 和 `Retry-After`，随后恢复 |
| `[mock:task-fail]`     | 排队、生成后返回任务失败（`status: failed`）  |
| `[mock:download-fail]` | 生成完成，下载持续返回 `503`                  |

使用场景标记时，在下一行填写视频提示词。成功任务返回同一段 4 秒、720p 的合成 MP4 样片。Backend 热重启期间 Mock 保留任务，结束本次桌面开发后清空模拟任务。

## Packaging

```bash
# macOS Apple Silicon：生成 .dmg
pnpm tauri:build:macos:arm64

# Windows x64：在 Windows 原生打包，或在 Mac 交叉生成 NSIS .exe 安装包
pnpm tauri:build:windows:x64
```

Mac 交叉打包 Windows 需要 Windows Rust target、cargo-xwin、LLVM 和 NSIS，入口会检查工具并自动选择交叉编译。配置步骤及产物目录见 [桌面发行](docs/release/desktop-distribution.md#mac-交叉打包-windows)。Windows 交叉打包只校验资源，安装包仍需在 Windows 上验证运行。

## Verification

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
```

当前阶段不运行自动化测试。架构与实施边界见 [架构文档](docs/architecture/README.md)，Pi 官方文档快照见 [docs/pi](docs/pi/README.md)。

## License

本项目采用 [Apache License 2.0](LICENSE) 开源。

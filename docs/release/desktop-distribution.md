# 桌面发行

## 支持目标

分别生成两个目标安装包，不生成 macOS Intel 或 Universal 包：

| 系统    | 架构          | Tauri target triple      | 安装包 |
| ------- | ------------- | ------------------------ | ------ |
| macOS   | Apple Silicon | `aarch64-apple-darwin`   | `.dmg` |
| Windows | x64           | `x86_64-pc-windows-msvc` | `.exe` |

macOS ARM64 安装包在 Apple Silicon Mac 上原生生成；Windows x64 安装包既可在 Windows x64 上原生生成，也可在 macOS ARM64/x64 上交叉生成。交叉打包使用与随包 Node.js ABI 匹配的目标架构 SQLite 预编译模块；其他跨系统或跨架构组合不支持。

## 版本管理

产品版本遵循 [Semantic Versioning](https://semver.org/)，并以仓库根目录 `package.json` 的 `version` 为唯一来源。Tauri 在打包时读取该值，Vite 也会在构建桌面前端时将它注入聊天和设置侧栏的版本标签。

准备产品版本时，在干净的 Git 工作区执行 pnpm 标准版本命令：

```bash
pnpm version patch
```

也可用 `pnpm version minor` 或 `pnpm version major` 升级次版本或主版本，或用 `pnpm version 0.1.5` 指定版本。默认行为会更新根目录 `package.json`，并创建版本提交及 `v` 前缀 Git tag；不会同步其他 workspace 包的版本。不要单独修改 `tauri.conf.json` 或 UI 中的版本号。

如果需要将根目录及 `apps/*`、`packages/*` 下所有包的 `package.json` 版本同步为同一 `major.minor.patch` 版本，可执行：

```bash
pnpm version:set 0.1.5
```

该命令只更新各 `package.json` 的 `version` 字段，不创建 Git 提交或 tag；用于发版时需自行提交版本变更并创建对应的 `v` tag。

## 发版流程

1. 确保产品代码已提交且工作区干净。仅更新产品版本时，使用 `pnpm version patch`（或 `minor`、`major`、指定版本）；若需同步所有 workspace 包，则使用 `pnpm version:set <版本>`。
2. 执行 `pnpm install --frozen-lockfile` 和 `pnpm check`，确认将要发布的提交通过完整检查。
3. 使用 `pnpm version` 时，它会按默认行为创建版本提交和 tag。使用 `pnpm version:set` 时，手动提交版本变更，并创建带更新说明的 annotated tag；工作流会把完整 tag message（含第一段）加入 Release notes，说明内容按下方「Release notes 编写规范」编写。

4. 推送版本提交与 tag，例如 `git push origin main v0.1.5`。Tag push 会触发多平台构建；成功后工作流自动创建 Draft Release，将 annotated tag 的完整 message 放在 GitHub 自动生成的提交说明之前，并附上安装提示及构建产物。轻量 tag 或没有 message 的 annotated tag 会提示使用 GitHub 自动生成的说明。检查 Draft 后点击 Publish。

## Release notes 编写规范

annotated tag 的 message 会成为 Draft Release 的说明正文：工作流取完整 tag message（含第一段），GitHub 自动生成的提交说明追加在后面。说明面向使用者，按以下骨架编写，空分组直接省略：

```markdown
> [!IMPORTANT]
> 仅在有必须操作时出现：需要重装、重新登录或默认行为变化

## 新增

## 改进

## 修复

## 升级与下载

- 是否需要迁移配置或数据。
- 应用内更新：**设置 → 关于 → 检查更新**。
- macOS（Apple Silicon）与 Windows（x64）安装包及 `SHA256SUMS.txt`。
```

写作规则：

- 写用户能做什么或会注意到什么，不写实现；一条一事，动词开头，尽量控制在 40 字以内。
- 涉及界面位置时写成可定位路径，例如 **设置 → 外观**。
- 行为变化要写明是否需要用户重新操作。
- 修复按用户看到的症状描述，不写根因；性能改动给出前后数字。
- 术语与界面文案保持一致。
- 不写类名、模块名、协议字段、依赖升级、重构与合并冲突处理。
- 未签名安装包的隔离属性与 SmartScreen 提示由工作流自动添加，正文不要重复。

发布前确认：分组完整且没有空标题；没有内部实现名词；必须操作已置顶；升级与下载信息齐全；tag message 第一段没有被省略。

## GitHub Actions 自动发版

仓库通过 `.github/workflows/release.yml` 自动完成多平台原生构建与发版：

- **Tag 发版**：按上述流程推送与根目录 `package.json` 版本一致的 `v*` tag（如 `v0.1.2`）后，工作流先在 Ubuntu 上校验版本号一致性并执行 `pnpm check`，随后在 `macos-15`（Apple Silicon）和 `windows-latest`（x64）两个原生 Runner 上并行构建安装包并统一重命名为 `Meerkat-<version>-darwin-arm64.dmg` 与 `Meerkat-<version>-win32-x64-setup.exe`，最后汇总产物并生成 `SHA256SUMS.txt`，自动创建 **Draft GitHub Release**（tag 含 `-` 时自动标记为预发布）。如 tag 是 annotated tag，Release notes 会包含完整 tag message（含第一段）及 GitHub 自动生成的提交说明；检查附件与说明后点击 Publish 即可公开。
- **手动试跑**：在 GitHub Actions 页面的 **Release Desktop** 工作流中点击 **Run workflow**（`workflow_dispatch`），会完整执行校验与双平台构建，并将安装包上传为 Workflow Artifacts 供下载验证，不会创建 GitHub Release。

## 软件更新检查

正式桌面版每次启动进程时会在后台查询 [GitHub Releases 的最新正式版](https://api.github.com/repos/eraticx/meerkat/releases/latest)，按 SemVer 比较发布标签与应用版本。恢复托盘窗口不会重复检查，开发版不自动检查。用户也可从「设置 → 关于」或 macOS 应用菜单手动检查，进行中的请求会复用。

发现新版后，会话侧栏底部「设置」右侧显示「更新」按钮，「设置 → 关于」也会展示新版本并提供「下载更新」。用户点击更新后，应用分块下载该发布 tag 对应的平台更新包，侧栏以环形进度展示下载状态，「设置 → 关于」同步显示百分比进度与「取消下载」。取消会停止传输并释放临时文件，再次点击「更新」或「下载更新」可从头下载。

更新包写入 `~/.meerkat/updates/` 下由当前进程持有的临时文件，开发版使用 `~/.meerkat-dev/updates/`。应用同时用内置公钥流式验证 Minisign 预哈希签名，下载和验签均成功后弹出确认对话框提示「立即更新」，用户也可稍后通过侧栏「更新」按钮或「设置 → 关于」确认安装。下载失败、候选版本变化或应用退出时释放待安装文件，下次从头下载。

安装前再次分块验签。验签失败会丢弃待安装文件，用户可重试下载。平台安装失败时可用同一文件重试安装。

- macOS 直接从 `.app.tar.gz` 文件流解包，通过 Tauri 替换应用 bundle，失败时回滚。安装成功后，等待旧进程退出，再由系统打开原路径的 `.app`，以便复用已固定的 Dock 图标。若无法安排延迟启动，则回退到 Tauri 默认重启。
- Windows 分块复制为供系统启动的临时 `.exe`，因此安装阶段会短暂占用两份更新包的空间。应用验签该安装器并等待 Backend 退出后，启动 NSIS 并退出，随后由安装器按安装模式重新启动应用。

[本地 Tauri updater 扩展](../../apps/desktop/src-tauri/vendor/tauri-plugin-updater/README.md)

若当前安装包未配置更新公钥、目标版本没有匹配当前平台的签名产物，或网络与验签失败，关于页会区分具体原因并保留前往 GitHub release 的手动回退（可重试场景同时提供重试），不安装未验签的文件。首个包含 updater 公钥的版本仍需先手动安装；之后客户端才会应用内更新。updater 资源签名与 Apple Developer ID 签名、公证及 Windows Authenticode 不同，不能消除 Gatekeeper/SmartScreen 提示。

### 更新签名配置

生成 Tauri updater 公私钥可使用：

```bash
pnpm --filter @meerkat/desktop exec tauri signer generate -w ~/.tauri/meerkat.key
```

生成后，发布维护者只在受保护的 GitHub Actions secret 中保存私钥内容 `TAURI_SIGNING_PRIVATE_KEY`（以及如设置了密码时的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`），并将配套 `.pub` 公钥内容设置为仓库/组织 Actions variable `TAURI_UPDATER_PUBLIC_KEY`。私钥不得写入仓库、配置文件或工作流输出。发布工作流要求私钥和公钥同时存在或同时缺省；只配置其中之一时立即失败。没有配置时仍发布原来的 `.dmg` 与 `.exe` 手动安装包，不生成更新清单。

配置完整时，工作流会在构建前通过 `apps/desktop/scripts/create-updater-config.mjs` 校验 `TAURI_UPDATER_PUBLIC_KEY` 并生成临时 Tauri 覆盖配置（合并 `createUpdaterArtifacts: true` 与 `plugins.updater.pubkey`），再由两个原生构建各自生成 Tauri 更新 bundle 与签名。macOS 构建命令在启用更新签名时追加 `app` bundle target，因为 tauri-bundler 仅在构建目标包含 `app` 时归档 `.app.tar.gz`；只构建 `dmg` 不会产出更新包。整理后的更新产物分别为 `meerkat-<version>-darwin-arm64.app.tar.gz`（及 `.sig`）和复用同名的 `Meerkat-<version>-win32-x64-setup.exe`（及 `.sig`）；合并后由发行脚本校验并生成带固定 release tag URL 的 `latest.json`，只有确认两个平台资源及签名都齐全才上传清单。

## 构建前提

- Node.js 24.x（`>=24 <25`）；安装包内嵌的运行时固定为 `24.18.1`。
- pnpm `11.10.0` 或兼容的 11.x 版本。
- 使用 rustup 管理 Rust。桌面构建和发版工作流使用 `rust-toolchain.toml` 固定的 Rust 1.100.1，Tauri Rust crate、JavaScript API 和 CLI 使用 2.13.0。
- macOS 安装 Xcode Command Line Tools。
- Windows 原生构建安装 Visual Studio 2022 Build Tools 的 Desktop development with C++ 工作负载。

先安装锁定依赖并执行仓库检查：

```bash
pnpm install --frozen-lockfile
pnpm check
```

## 构建命令

macOS ARM64 命令在 Apple Silicon Mac 上执行；Windows 命令可在 Windows x64 或 Mac 上执行：

```bash
pnpm tauri:build:macos:arm64
pnpm tauri:build:windows:x64
```

发行准备阶段会完成以下工作：

1. 编译 Backend 及其 workspace 依赖。
2. 原生构建重建 `better-sqlite3`；交叉构建跳过宿主架构重建，下载并校验 `better-sqlite3 12.11.1` 的 Node ABI 137、目标平台 x64 预编译模块，依赖版本不一致时终止。
3. 生成只包含生产依赖且不依赖符号链接的 Backend 部署目录，避免 Tauri 复制资源时丢失 pnpm 包入口。
4. 合并 Backend JavaScript，保留 SQLite 原生模块、ripgrep 和图片处理所需的 Photon WASM；WASM 与 `dist/main.js` 放在同一目录，通过 ESM 兼容的 `__dirname` 读取。交叉构建从目标平台的 `@vscode/ripgrep-win32-x64 1.18.0` npm 发布包提取二进制并补充许可证。移除内部源码、Turbo 日志和 pnpm 构建元数据，并拒绝包含构建机路径、敏感文件或凭证特征的资源目录。
5. 下载并校验固定版本的官方 Node.js 运行时。
6. 原生构建使用随包 Node.js 实际加载 SQLite 原生模块并执行 Backend 启停校验；Windows 交叉构建校验固定版本与摘要、资源完整性，以及 Node、SQLite 和 ripgrep 的 Windows PE x64 文件头，跳过 Backend 启动校验并提示“未验证 Windows 运行”。
7. 由 Tauri 打包 Node sidecar、Backend 资源和桌面前端。

macOS 命令会设置 `CI=true`，让 Tauri 跳过依赖 Finder 自动化权限的 DMG 窗口美化步骤。安装镜像仍包含应用和 Applications 链接，但不固定 Finder 窗口与图标位置。

产物位于 `apps/desktop/src-tauri/target/<target-triple>/release/bundle/`。未显式传入 target 时，Tauri 可能使用不带 triple 的 `target/release/bundle/` 目录。

## Mac 交叉打包 Windows

先手动配置工具；打包脚本不会自动安装它们：

```bash
brew install llvm lld nsis
rustup target add x86_64-pc-windows-msvc
cargo install --locked cargo-xwin
export PATH="$(brew --prefix llvm)/bin:$(brew --prefix lld)/bin:$PATH"
```

Homebrew 将 LLD 作为独立的 `lld` 包提供，`lld-link` 需要单独安装，不能仅安装 `llvm`。将 LLVM 和 LLD 的 PATH 配置加入自己的 shell 配置后，后续终端也可使用。入口检查 Windows Rust target、cargo-xwin、`clang-cl`、`lld-link`、`llvm-rc` 和 `makensis`；工具缺失时提前终止并给出配置指引。

继续使用原命令，无需手动指定 runner：

```bash
pnpm tauri:build:windows:x64
```

macOS 自动使用 `cargo-xwin` 编译 Rust 桌面程序，并由 NSIS 生成安装包；Windows x64 继续使用原生工具链。首次交叉构建需要联网，由 cargo-xwin 下载 Windows SDK/CRT，发行准备脚本下载固定版本的 Node、SQLite 和 ripgrep。SDK 默认缓存于 `apps/desktop/src-tauri/target/xwin-cache/`，可通过已有的 `XWIN_CACHE_DIR` 配置覆盖；发行资源缓存于 `apps/desktop/src-tauri/target/release-cache/`。

Windows 安装包位于 `apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`。交叉打包不使用 Wine，也不启动 Windows Backend；固定摘要、ABI 元数据和文件头校验不能替代真实 Windows 上的启动与安装验证。

更新随包 Node.js、SQLite 或 ripgrep 版本时，应同步核对 ABI、预编译文件和脚本中固定的 SHA-256；不要仅改版本号。

## 运行时边界

正式应用只允许一个桌面实例。Tauri 启动内置 Node.js 和 Backend，Backend 固定监听 `127.0.0.1:16769` 并使用临时会话令牌，在就绪后才挂载业务界面；端口被占用时启动失败。前端直接加载打包资源，不启动 Vite 开发服务器。普通 API 使用 Bearer Token；图片读取使用同一临时令牌的查询参数。应用退出时先请求 Backend 关闭，超时后再终止进程。

正式数据仍保存在 `~/.meerkat`，不写入应用安装目录或仓库。开发和本地打包测试继续使用 `~/.meerkat-dev`。

## 未签名安装包

当前没有 Apple Developer 或 Windows 代码签名证书，产物只适合内部测试分发：

- macOS 未配置 Apple Developer ID 签名与公证，通过浏览器下载的每个新版本都可能带有 `com.apple.quarantine` 隔离属性，直接打开可能被 Gatekeeper 拦截并提示“已损坏，无法打开”。将应用拖入 `/Applications` 后，可在终端执行 `xattr -dr com.apple.quarantine /Applications/Meerkat.app` 移除当前版本及其内部文件的隔离属性，再打开即可。该命令只作用于当前安装的版本；后续重新下载并安装的新版本若仍带隔离属性，需要再次执行。
- Windows 会显示未知发布者，并可能触发 SmartScreen；接收者需要确认仍要运行。

面向公众发布前，应分别补充 Apple Developer ID 签名与公证，以及 Windows Authenticode 代码签名。

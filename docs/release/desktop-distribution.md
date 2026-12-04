# 桌面发行

## 支持目标

分别生成三个目标安装包，不生成 macOS Universal 包：

| 系统    | 架构          | Tauri target triple      | 安装包 |
| ------- | ------------- | ------------------------ | ------ |
| macOS   | Apple Silicon | `aarch64-apple-darwin`   | `.dmg` |
| macOS   | Intel         | `x86_64-apple-darwin`    | `.dmg` |
| Windows | x64           | `x86_64-pc-windows-msvc` | `.exe` |

macOS ARM64 安装包在 Apple Silicon Mac 上原生生成；macOS x64 安装包既可在 Intel Mac 上原生生成，也可在 Apple Silicon Mac 上交叉生成，后者需要 Rosetta 2 校验随包运行时。Windows x64 安装包既可在 Windows x64 上原生生成，也可在 macOS ARM64/x64 上交叉生成。交叉打包使用与随包 Node.js ABI 匹配的目标架构 SQLite 预编译模块；其他跨系统或跨架构组合不支持。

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
3. 使用 `pnpm version` 时，它会按默认行为创建版本提交和 tag。使用 `pnpm version:set` 时，手动提交版本变更，并创建带更新说明的 annotated tag；工作流会把 tag 正文加入 Release notes。

4. 推送版本提交与 tag，例如 `git push origin main v0.1.5`。Tag push 会触发多平台构建；成功后工作流自动创建 Draft Release，将 annotated tag 正文放在 GitHub 自动生成的提交说明之前，并附上安装提示及构建产物。轻量 tag 或没有正文的 annotated tag会提示使用 GitHub 自动生成的说明。检查 Draft 后点击 Publish。

## GitHub Actions 自动发版

仓库通过 `.github/workflows/release.yml` 自动完成多平台原生构建与发版：

- **Tag 发版**：按上述流程推送与根目录 `package.json` 版本一致的 `v*` tag（如 `v0.1.2`）后，工作流先在 Ubuntu 上校验版本号一致性并执行 `pnpm check`，随后在 `macos-15`（Apple Silicon）、`macos-15-intel`（Intel）和 `windows-latest`（x64）三个原生 Runner 上并行构建 `.dmg` 与 NSIS `.exe` 安装包，最后汇总产物并生成 `SHA256SUMS.txt`，自动创建 **Draft GitHub Release**（tag 含 `-` 时自动标记为预发布）。如 tag 是 annotated tag，Release notes 会包含 tag 正文及 GitHub 自动生成的提交说明；检查附件与说明后点击 Publish 即可公开。
- **手动试跑**：在 GitHub Actions 页面的 **Release Desktop** 工作流中点击 **Run workflow**（`workflow_dispatch`），会完整执行校验与三平台构建，并将安装包上传为 Workflow Artifacts 供下载验证，不会创建 GitHub Release。

## 软件更新检查

正式桌面版每次启动进程时会在后台查询 [GitHub Releases 的最新正式版](https://api.github.com/repos/eraticx/meerkat/releases/latest)，按 SemVer 比较发布标签与应用版本。恢复托盘窗口不会重复检查，开发版不自动检查。用户也可从「设置 → 关于」或 macOS 应用菜单手动检查，进行中的请求会复用。

发现新版后自动下载该发布 tag 对应的平台更新包。下载进度显示于关于页；自动下载进行时启动不等待，完成后提醒用户。更新包只有通过 Tauri updater 公钥验签后才保存在当前应用进程的内存中，并显示「立即更新」。用户可稍后从「设置 → 关于」安装；未确认前不会安装、退出或重启。完全退出应用后该内存包不保留，再次打开时会重新检查和下载。

macOS 使用 `.app.tar.gz` 更新包就地替换应用 bundle，并通过 Tauri 重启流程重新启动；Windows 使用已签名的 NSIS `.exe` 更新包，点击安装后会先按 Backend 生命周期请求并等待 Backend 退出，再启动 NSIS 安装器。安装器会退出应用并按安装模式重新启动应用。

若版本没有匹配当前平台的签名产物、网络或验签失败，关于页保留重试与前往 GitHub release 的手动回退，不安装未验签的文件。首个包含 updater 的版本仍需先手动安装；之后客户端才会应用内更新。updater 资源签名与 Apple Developer ID 签名、公证及 Windows Authenticode 不同，不能消除 Gatekeeper/SmartScreen 提示。

### 更新签名配置

生成 Tauri updater 公私钥后，发布维护者只在受保护的 GitHub Actions secret 中保存 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，并将配套公钥设置为仓库/组织 Actions variable `TAURI_UPDATER_PUBLIC_KEY`。私钥不得写入仓库、配置文件或工作流输出。发布工作流要求私钥和公钥同时存在或同时缺省；只配置其中之一时立即失败。没有配置时仍发布原来的 `.dmg` 与 `.exe` 手动安装包，不生成更新清单。

配置完整时，三个原生构建各自生成 Tauri 更新 bundle 与签名。macOS 构建命令在启用更新签名时追加 `app` bundle target，因为 tauri-bundler 仅在构建目标包含 `app` 时归档 `.app.tar.gz`；只构建 `dmg` 不会产出更新包。macOS ARM64、macOS x64 和 Windows x64 更新资源在合并后由发行脚本校验，并生成带固定 release tag URL 的 `latest.json`；只有确认三个平台资源及签名都齐全才上传清单。

## 构建前提

- Node.js 24.x（`>=24 <25`）；安装包内嵌的运行时固定为 `24.18.1`。
- pnpm `11.10.0` 或兼容的 11.x 版本。
- Rust stable，最低版本沿用根目录 README 的要求。
- macOS 安装 Xcode Command Line Tools。
- Windows 原生构建安装 Visual Studio 2022 Build Tools 的 Desktop development with C++ 工作负载。

先安装锁定依赖并执行仓库检查：

```bash
pnpm install --frozen-lockfile
pnpm check
```

## 构建命令

macOS ARM64 命令在 Apple Silicon Mac 上执行，macOS x64 命令可在 Intel Mac 或已配置 Rosetta 2 的 Apple Silicon Mac 上执行；Windows 命令可在 Windows x64 或 Mac 上执行：

```bash
pnpm tauri:build:macos:arm64
pnpm tauri:build:macos:x64
pnpm tauri:build:windows:x64
```

发行准备阶段会完成以下工作：

1. 编译 Backend 及其 workspace 依赖。
2. 原生构建重建 `better-sqlite3`；交叉构建跳过宿主架构重建，下载并校验 `better-sqlite3 12.11.1` 的 Node ABI 137、目标平台 x64 预编译模块，依赖版本不一致时终止。
3. 生成只包含生产依赖且不依赖符号链接的 Backend 部署目录，避免 Tauri 复制资源时丢失 pnpm 包入口。
4. 合并 Backend JavaScript，保留 SQLite 原生模块、ripgrep 和图片处理所需的 Photon WASM；WASM 与 `dist/main.js` 放在同一目录，通过 ESM 兼容的 `__dirname` 读取。交叉构建从目标平台的 `@vscode/ripgrep-darwin-x64` 或 `@vscode/ripgrep-win32-x64 1.18.0` npm 发布包提取二进制并补充许可证。移除内部源码、Turbo 日志和 pnpm 构建元数据，并拒绝包含构建机路径、敏感文件或凭证特征的资源目录。
5. 下载并校验固定版本的官方 Node.js 运行时。
6. 原生构建使用随包 Node.js 实际加载 SQLite 原生模块；Apple Silicon 交叉生成 macOS x64 时，先校验 SQLite 和 ripgrep 的 x64 Mach-O 文件头，再通过 Rosetta 2 执行随包 Node.js 和 Backend 启停校验。Windows 交叉构建校验固定版本与摘要、资源完整性，以及 Node、SQLite 和 ripgrep 的 Windows PE x64 文件头；跳过 Backend 启动校验并提示“未验证 Windows 运行”。
7. 由 Tauri 打包 Node sidecar、Backend 资源和桌面前端。

macOS 命令会设置 `CI=true`，让 Tauri 跳过依赖 Finder 自动化权限的 DMG 窗口美化步骤。安装镜像仍包含应用和 Applications 链接，但不固定 Finder 窗口与图标位置。

产物位于 `apps/desktop/src-tauri/target/<target-triple>/release/bundle/`。未显式传入 target 时，Tauri 可能使用不带 triple 的 `target/release/bundle/` 目录。

## Apple Silicon 交叉打包 macOS x64

先配置 x64 Rust target 和 Rosetta 2；打包脚本不会自动安装它们：

```bash
rustup target add x86_64-apple-darwin
# 尚未安装 Rosetta 2 时执行
softwareupdate --install-rosetta --agree-to-license
```

继续使用 `pnpm tauri:build:macos:x64`。发行环境检查会提前确认 Rosetta 2 可运行 x64 程序；资源准备阶段下载固定版本的 macOS x64 Node.js、SQLite 和 ripgrep，并在 Rosetta 下执行 Backend 启停校验。Intel Mac 上执行该命令仍使用原生构建流程。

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

# Tauri updater 本地维护说明

来源为 `tauri-plugin-updater` 2.14.1 的发布包。Cargo 在本地编译这份源码，Tauri 构建脚本生成插件权限文件。[上游发布包](https://crates.io/crates/tauri-plugin-updater/2.14.1) · [上游源码](https://github.com/tauri-apps/plugins-workspace/tree/128190689dbe59b59d344e01bf07b00862aa3791/plugins/updater)

`src/updater/file.rs` 将 HTTPS 响应分块写入进程持有的临时文件，同时用 Minisign 流式验签。安装前重新验签，再调用 macOS bundle 替换或 Windows NSIS 启动逻辑。升级上游版本时，需要重新合并文件接口和安装入口的改动，并检查两个发布目标。

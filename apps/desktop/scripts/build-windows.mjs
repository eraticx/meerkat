import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { run } from "@tauri-apps/cli";

const WINDOWS_TARGET = "x86_64-pc-windows-msvc";
const desktopDirectory = resolve(import.meta.dirname, "..");

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Windows 打包失败。");
  process.exitCode = 1;
}

/** Builds Windows x64 with the native toolchain or cargo-xwin; missing tools fail before building. */
async function main() {
  if (!["darwin", "win32"].includes(process.platform) || !["arm64", "x64"].includes(process.arch)) {
    throw new Error("Windows x64 打包仅支持 macOS ARM64/x64 或 Windows x64 构建环境。");
  }
  if (process.platform === "win32" && process.arch !== "x64") {
    throw new Error("Windows 原生打包需要 x64 Node.js 和构建环境。");
  }

  const arguments_ = [
    "build",
    "--config",
    "src-tauri/tauri.release.conf.json",
    "--target",
    WINDOWS_TARGET,
    "--bundles",
    "nsis",
  ];
  if (process.platform === "darwin") {
    requireCrossBuildTools();
    process.env.XWIN_CACHE_DIR ||= resolve(desktopDirectory, "src-tauri/target/xwin-cache");
    arguments_.push("--runner", "cargo-xwin");
  }
  process.chdir(desktopDirectory);
  await run([...arguments_, ...process.argv.slice(2)], "tauri");
}

/** 检查交叉打包工具，缺失时提示对应安装包；不安装依赖或下载 Windows SDK。 */
function requireCrossBuildTools() {
  const missing = [];
  const rustTargets = probe("rustup", ["target", "list", "--installed"]);
  if (!rustTargets?.split(/\s+/).includes(WINDOWS_TARGET)) {
    missing.push(`Windows Rust target：rustup target add ${WINDOWS_TARGET}`);
  }
  if (probe("cargo-xwin", ["--version"]) === null) {
    missing.push("cargo-xwin：cargo install --locked cargo-xwin");
  }
  for (const [command, arguments_, formula] of [
    ["clang-cl", ["--version"], "llvm"],
    ["lld-link", ["--version"], "lld"],
    ["llvm-rc", ["/?"], "llvm"],
  ]) {
    if (probe(command, arguments_) === null) {
      missing.push(
        `${command}：brew install ${formula}，并将 $(brew --prefix ${formula})/bin 加入 PATH`,
      );
    }
  }
  if (probe("makensis", ["-VERSION"]) === null) {
    missing.push("NSIS：brew install nsis");
  }
  if (missing.length > 0) {
    throw new Error(`缺少 Windows 交叉打包工具，请先配置：\n- ${missing.join("\n- ")}`);
  }
}

/** @returns Command stdout on success, or null when unavailable, unsuccessful or timed out. */
function probe(command, arguments_) {
  const result = spawnSync(command, arguments_, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10_000,
  });
  return !result.error && result.status === 0 ? result.stdout : null;
}

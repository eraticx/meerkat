import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire, isBuiltin } from "node:module";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { clearTimeout } from "node:timers";
import { build } from "esbuild";

const NODE_VERSION = "24.18.1";
const RELEASE_BUILD_NODE_MAJOR = 24;
const NODE_LICENSE_SHA256 = "148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5";
const NODE_RELEASE_URL = `https://nodejs.org/dist/v${NODE_VERSION}`;
const NODE_LICENSE_URL = `https://raw.githubusercontent.com/nodejs/node/v${NODE_VERSION}/LICENSE`;
const RIPGREP_VERSION = "1.18.0";
const WINDOWS_TARGET_TRIPLE = "x86_64-pc-windows-msvc";
const MACOS_X64_TARGET_TRIPLE = "x86_64-apple-darwin";
const SQLITE_VERSION = "12.11.1";
// Matches the bundled Node.js 24.18.1 ABI and the upstream x64 prebuilds.
const SQLITE_NODE_ABI = 137;
const SQLITE_PREBUILDS = {
  [WINDOWS_TARGET_TRIPLE]: {
    archive: `better-sqlite3-v${SQLITE_VERSION}-node-v${SQLITE_NODE_ABI}-win32-x64.tar.gz`,
    archiveChecksum: "4ee5e653174d6ddd301605d351798cdae2613da06c4f37ecdce263021fcf1255",
    bindingChecksum: "e75b8c024a85179d8e0e51203a8b8867916e9a51327ce3953db5f8483cc9a91e",
  },
  [MACOS_X64_TARGET_TRIPLE]: {
    archive: `better-sqlite3-v${SQLITE_VERSION}-node-v${SQLITE_NODE_ABI}-darwin-x64.tar.gz`,
    archiveChecksum: "f9fe570a2ef7d6069196dd595f49bc8592574963dd1f249dcaa8878626773fc9",
    bindingChecksum: "682f2d9850acd02e6209a2c1c5f7db19ec8c51ecc761b71a5501df56557c2f11",
  },
};
const CHECK_ENVIRONMENT_ONLY_FLAG = "--check-environment";
const BACKEND_ENTRY_PATH = join("dist", "main.js");
const BACKEND_READY_PREFIX = "MEERKAT_BACKEND_READY ";
const SQLITE_BINDING_FILE = "better_sqlite3.node";
const PHOTON_WASM_FILE = "photon_rs_bg.wasm";
const CODEMODE_WORKER_FILE = "codemode-worker.js";
const QUICKJS_RESOURCE_FILES = new Set([
  "dist/node_modules/quickjs-wasi/package.json",
  "dist/node_modules/quickjs-wasi/quickjs.wasm",
]);
const RIPGREP_DIRECTORY = "tools";
// Upstream prebuilt binaries/WASM can embed their own CI builder's home directory
// (e.g. /Users/runner in @vscode/ripgrep), which collides with homedir() on GitHub Actions.
const UPSTREAM_PREBUILT_BINARY_FILES = new Set([
  SQLITE_BINDING_FILE,
  `dist/${PHOTON_WASM_FILE}`,
  "dist/node_modules/quickjs-wasi/quickjs.wasm",
  `${RIPGREP_DIRECTORY}/rg`,
  `${RIPGREP_DIRECTORY}/rg.exe`,
]);
const THIRD_PARTY_NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";
const RUNTIME_VERIFICATION_TIMEOUT_MS = 20_000;
const MAX_BACKEND_RESOURCE_FILES = 128;
const FORBIDDEN_RELEASE_FILE_EXTENSIONS = new Set([
  ".crt",
  ".db",
  ".key",
  ".log",
  ".mobileprovision",
  ".p12",
  ".pem",
  ".pfx",
  ".sqlite",
  ".sqlite3",
]);
const SENSITIVE_RELEASE_CONTENT_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
];

const TARGETS = {
  "aarch64-apple-darwin": {
    artifact: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
    checksum: "eb02f7fab96d3d67de40c5ec8566096fcb4c2026728787683ae5a97eb612b941",
    executable: `node-v${NODE_VERSION}-darwin-arm64/bin/node`,
    extension: "",
  },
  "x86_64-apple-darwin": {
    artifact: `node-v${NODE_VERSION}-darwin-x64.tar.gz`,
    checksum: "6fb20fceacbb157c2f95825b80df4a454a0f6d81cdcd7bb81eeae9147e0e76ec",
    executable: `node-v${NODE_VERSION}-darwin-x64/bin/node`,
    extension: "",
  },
  "x86_64-pc-windows-msvc": {
    artifact: "win-x64/node.exe",
    checksum: "ac51903c4c111815d52280b1fdcc8da067cbb37e2fe1a765097b85c3292c8582",
    executable: null,
    extension: ".exe",
  },
};

const RIPGREP_TARGETS = {
  "aarch64-apple-darwin": {
    packageName: "@vscode/ripgrep-darwin-arm64",
    binaryName: "rg",
    checksum: "6ef40346bf31fcce79d9614c7745c198542925a0c7d4911e1ffe794c53392ac1",
  },
  "x86_64-apple-darwin": {
    packageName: "@vscode/ripgrep-darwin-x64",
    binaryName: "rg",
    checksum: "f999495980a5e6f1e7d26461ef5768b4013a62df610ed7d77a8b2de247a5b228",
    archiveChecksum: "aa947ecde1761b0dd82de23ac3d99cfe31fc6f5595e451cf1016cd81f5e9cfab",
  },
  "x86_64-pc-windows-msvc": {
    packageName: "@vscode/ripgrep-win32-x64",
    binaryName: "rg.exe",
    checksum: "f9dde63498b3193f098355dbec97af99dc4f6b8fa0df5ed04114a03012c042cb",
    archiveChecksum: "725006b9662fa0f73cb0dc7d62b666524b80cfe125214ca75dab5293ef9e4203",
  },
};

const workspaceRoot = resolve(import.meta.dirname, "../../..");
const desktopDirectory = resolve(import.meta.dirname, "..");
const tauriDirectory = resolve(import.meta.dirname, "../src-tauri");
const backendResourceDirectory = join(tauriDirectory, "resources", "backend");
const binaryDirectory = join(tauriDirectory, "binaries");
const cacheDirectory = join(tauriDirectory, "target", "release-cache", `node-v${NODE_VERSION}`);

const scriptArguments = process.argv.slice(2);
if (scriptArguments.some((argument) => argument !== CHECK_ENVIRONMENT_ONLY_FLAG)) {
  throw new Error(`Unsupported release preparation argument: ${scriptArguments.join(" ")}`);
}
const targetTriple = await validateReleaseEnvironment();
if (!scriptArguments.includes(CHECK_ENVIRONMENT_ONLY_FLAG)) {
  await main(targetTriple);
}

/**
 * Prepares target-native Backend resources consumed by the Tauri bundler.
 *
 * @param targetTriple - Validated native or supported x64 cross-build target triple.
 */
async function main(targetTriple) {
  const target = TARGETS[targetTriple];

  buildBackend(targetTriple);
  await deployBackend(targetTriple);
  const nodeExecutable = await prepareNodeRuntime(targetTriple, target);
  await prepareNodeLicense();
  await verifyBackendDeployment(targetTriple);
  if (isWindowsCrossBuild(targetTriple)) {
    await Promise.all([
      verifyWindowsX64Binary(nodeExecutable, target.checksum),
      verifyWindowsX64Binary(
        join(backendResourceDirectory, SQLITE_BINDING_FILE),
        SQLITE_PREBUILDS[targetTriple].bindingChecksum,
      ),
      verifyWindowsX64Binary(
        join(backendResourceDirectory, RIPGREP_DIRECTORY, "rg.exe"),
        RIPGREP_TARGETS[targetTriple].checksum,
      ),
    ]);
    console.warn("Windows 交叉打包已通过资源静态校验；未验证 Windows 运行。");
  } else {
    await verifyPackagedRuntime(nodeExecutable, targetTriple);
  }
  console.info(`Prepared Meerkat release resources for ${targetTriple}.`);
}

/** @returns A supported native or x64 cross-build target triple used by release preparation. */
async function validateReleaseEnvironment() {
  await requireSafeReleaseEnvironment();
  requireSupportedNodeVersion();
  const targetTriple = resolveTargetTriple();
  if (!TARGETS[targetTriple]) {
    throw new Error(`Unsupported release target: ${targetTriple}`);
  }
  requireSupportedBuildHost(targetTriple);
  if (
    targetTriple !== resolveNativeHostTriple() &&
    process.versions.modules !== String(SQLITE_NODE_ABI)
  ) {
    throw new Error(`Cross-build SQLite prebuilds require Node ABI ${SQLITE_NODE_ABI}.`);
  }
  return targetTriple;
}

/** Prevents ignored local configuration from being embedded into the production frontend. */
async function requireSafeReleaseEnvironment() {
  if (process.env.VITE_MEERKAT_BACKEND_URL?.trim()) {
    throw new Error("VITE_MEERKAT_BACKEND_URL must not be set for a packaged release.");
  }

  for (const fileName of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    const path = join(desktopDirectory, fileName);
    try {
      await access(path);
    } catch (error) {
      if (isMissingFile(error)) continue;
      throw error;
    }
    throw new Error(`${fileName} must be removed before building a packaged release.`);
  }
}

/** Ensures native dependencies are built with the packaged runtime's Node major. */
function requireSupportedNodeVersion() {
  if (!process.versions.node.startsWith(`${RELEASE_BUILD_NODE_MAJOR}.`)) {
    throw new Error(
      `Release preparation requires Node.js ${RELEASE_BUILD_NODE_MAJOR}.x; received ${process.versions.node}.`,
    );
  }
}

/** @returns The Tauri target triple supplied by the CLI or derived from the native host. */
function resolveTargetTriple() {
  if (process.env.TAURI_ENV_TARGET_TRIPLE) {
    return process.env.TAURI_ENV_TARGET_TRIPLE;
  }
  return resolveNativeHostTriple();
}

/** @returns The release target triple matching the current process platform and architecture. */
function resolveNativeHostTriple() {
  if (process.platform === "darwin" && process.arch === "arm64") {
    return "aarch64-apple-darwin";
  }
  if (process.platform === "darwin" && process.arch === "x64") {
    return "x86_64-apple-darwin";
  }
  if (process.platform === "win32" && process.arch === "x64") {
    return "x86_64-pc-windows-msvc";
  }
  throw new Error(`Unsupported release host: ${process.platform}/${process.arch}`);
}

/**
 * Allows native builds, Apple Silicon-to-macOS x64 builds and macOS-to-Windows x64 builds.
 *
 * @param targetTriple - Supported Tauri target triple requested by the build.
 * @throws When the host/target combination is unsupported or macOS x64 cannot run via Rosetta.
 */
function requireSupportedBuildHost(targetTriple) {
  const hostTriple = resolveNativeHostTriple();
  const macosX64CrossBuild =
    hostTriple === "aarch64-apple-darwin" && targetTriple === MACOS_X64_TARGET_TRIPLE;
  if (targetTriple !== hostTriple && !isWindowsCrossBuild(targetTriple) && !macosX64CrossBuild) {
    throw new Error(
      `Release target ${targetTriple} cannot be built on ${hostTriple}. Only native builds, Apple Silicon-to-macOS x64 builds and macOS-to-Windows x64 cross-builds are supported.`,
    );
  }
  if (macosX64CrossBuild) {
    const result = spawnSync("/usr/bin/arch", ["-x86_64", "/usr/bin/true"], { stdio: "pipe" });
    if (result.error || result.status !== 0) {
      throw new Error(
        "macOS x64 cross-builds require Rosetta 2 for runtime verification. Install it with: softwareupdate --install-rosetta --agree-to-license",
      );
    }
  }
}

/** @returns Whether release preparation uses Windows prebuilds on a supported macOS host. */
function isWindowsCrossBuild(targetTriple) {
  return process.platform === "darwin" && targetTriple === WINDOWS_TARGET_TRIPLE;
}

/** Compiles Backend; native builds rebuild SQLite, while cross-builds use a pinned prebuild. */
function buildBackend(targetTriple) {
  run("pnpm", ["--dir", workspaceRoot, "--filter", "@meerkat/backend...", "build"]);
  if (targetTriple !== resolveNativeHostTriple()) return;
  run("pnpm", [
    "--dir",
    workspaceRoot,
    "--filter",
    "@meerkat/backend",
    "rebuild",
    "better-sqlite3",
  ]);
}

/** @returns A promise resolved after a bundled Backend and its native binding are deployed. */
async function deployBackend(targetTriple) {
  const resourcesDirectory = dirname(backendResourceDirectory);
  await mkdir(resourcesDirectory, { recursive: true });
  // Keep the staging directory on the resource volume so the final rename works across Windows drives.
  const stagingRoot = await mkdtemp(join(resourcesDirectory, ".meerkat-backend-"));
  const stagedBackend = join(stagingRoot, "backend");
  try {
    run("pnpm", [
      "--dir",
      workspaceRoot,
      "--config.node-linker=hoisted",
      // Enable lockfile-based deploy only here; development keeps linked workspace packages.
      "--config.inject-workspace-packages=true",
      "--filter",
      "@meerkat/backend",
      "deploy",
      "--prod",
      stagedBackend,
    ]);
    await bundleBackendDeployment(stagedBackend, targetTriple);
    await assertSafeBackendDeployment(stagedBackend, stagingRoot);
    await rm(backendResourceDirectory, { recursive: true, force: true });
    await rename(stagedBackend, backendResourceDirectory);
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

/** Bundles JavaScript with lazy Codemode worker/QuickJS resources, SQLite, ripgrep and Photon WASM. */
async function bundleBackendDeployment(deploymentDirectory, targetTriple) {
  const nodeModulesDirectory = join(deploymentDirectory, "node_modules");
  const sourceEntry = join(deploymentDirectory, BACKEND_ENTRY_PATH);
  const bundleDirectory = join(deploymentDirectory, ".bundle");
  const bundleEntry = join(bundleDirectory, "main.js");
  await prepareBundledSqlite(deploymentDirectory, nodeModulesDirectory, targetTriple);
  const thirdPartyNotices = await createThirdPartyNotices(nodeModulesDirectory);
  const ripgrepNotice = await prepareBundledRipgrep(
    deploymentDirectory,
    nodeModulesDirectory,
    targetTriple,
  );

  await rm(bundleDirectory, { recursive: true, force: true });
  await mkdir(bundleDirectory, { recursive: true });
  await build({
    absWorkingDir: deploymentDirectory,
    banner: {
      // Bundled CommonJS code loads Photon's WASM relative to the final ESM entry.
      js: [
        'import { createRequire as __meerkatCreateRequire } from "node:module";',
        "const require = __meerkatCreateRequire(import.meta.url);",
        "const __dirname = import.meta.dirname;",
      ].join("\n"),
    },
    bundle: true,
    define: { PI_BUNDLED_NODE: "true" },
    entryPoints: [sourceEntry],
    format: "esm",
    legalComments: "none",
    logLevel: "warning",
    outfile: bundleEntry,
    platform: "node",
    target: `node${RELEASE_BUILD_NODE_MAJOR}`,
  });

  await prepareBundledCodemode(nodeModulesDirectory, bundleDirectory);
  // Worker 是独立执行入口，不能依赖主 bundle 内的模块或部署后移除的 node_modules。
  await build({
    absWorkingDir: deploymentDirectory,
    entryPoints: [join(deploymentDirectory, "dist", "telemetry", "telemetry-worker.js")],
    outfile: join(bundleDirectory, "telemetry-worker.js"),
    bundle: true,
    banner: {
      js: 'import { createRequire as __meerkatWorkerRequire } from "node:module"; const require = __meerkatWorkerRequire(import.meta.url);',
    },
    format: "esm",
    legalComments: "none",
    logLevel: "warning",
    platform: "node",
    target: `node${RELEASE_BUILD_NODE_MAJOR}`,
  });
  await Promise.all([
    copyFile(
      join(nodeModulesDirectory, "@silvia-odwyer", "photon-node", PHOTON_WASM_FILE),
      join(bundleDirectory, PHOTON_WASM_FILE),
    ),
    writeFile(
      join(deploymentDirectory, THIRD_PARTY_NOTICES_FILE),
      thirdPartyNotices + ripgrepNotice,
    ),
  ]);
  await rm(join(deploymentDirectory, "dist"), { recursive: true, force: true });
  await rename(bundleDirectory, join(deploymentDirectory, "dist"));
  await Promise.all(
    [
      ".turbo",
      "drizzle.config.ts",
      "node_modules",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "src",
      "test",
      "tests",
      "tsconfig.json",
    ].map((path) => rm(join(deploymentDirectory, path), { recursive: true, force: true })),
  );
  await writeFile(
    join(deploymentDirectory, "package.json"),
    `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`,
  );
}

/**
 * Builds the public Codemode worker export as a self-contained Node/data-URL entry.
 * Retains only QuickJS's WASM and a minimal export map for Pi's createRequire().resolve() lookup.
 */
async function prepareBundledCodemode(nodeModulesDirectory, bundleDirectory) {
  const piDirectory = dirname(
    await realpath(
      join(nodeModulesDirectory, "@earendil-works", "pi-coding-agent", "package.json"),
    ),
  );
  const piRequire = createRequire(join(piDirectory, "package.json"));
  const workerPath = join(bundleDirectory, CODEMODE_WORKER_FILE);
  const worker = await build({
    absWorkingDir: piDirectory,
    stdin: {
      contents: 'import "@earendil-works/pi-codemode/worker";',
      resolveDir: piDirectory,
      sourcefile: "codemode-worker-entry.js",
    },
    bundle: true,
    format: "esm",
    legalComments: "none",
    logLevel: "warning",
    metafile: true,
    outfile: workerPath,
    platform: "node",
    target: `node${RELEASE_BUILD_NODE_MAJOR}`,
  });
  const imports = Object.values(worker.metafile.outputs).flatMap((output) => output.imports);
  if (
    imports.some((entry) => !isBuiltin(entry.path)) ||
    /\bimport\.meta\b/.test(await readFile(workerPath, "utf8"))
  ) {
    throw new Error(
      "Codemode worker must run from a data URL without relative imports or import.meta.",
    );
  }
  const manifest = JSON.parse(
    await readFile(piRequire.resolve("quickjs-wasi/package.json"), "utf8"),
  );
  const resources = join(bundleDirectory, "node_modules", "quickjs-wasi");
  await mkdir(resources, { recursive: true });
  await copyFile(piRequire.resolve("quickjs-wasi/quickjs.wasm"), join(resources, "quickjs.wasm"));
  await writeFile(
    join(resources, "package.json"),
    `${JSON.stringify(
      {
        name: "quickjs-wasi",
        version: manifest.version,
        type: "module",
        exports: { "./quickjs.wasm": "./quickjs.wasm" },
      },
      null,
      2,
    )}\n`,
  );
}

/**
 * Copies the matching SQLite binding; cross-builds require a version- and ABI-pinned prebuild.
 * @throws When the deployed dependency version, artifact checksum or target architecture differs.
 */
async function prepareBundledSqlite(deploymentDirectory, nodeModulesDirectory, targetTriple) {
  const sqliteDirectory = join(nodeModulesDirectory, "better-sqlite3");
  const destination = join(deploymentDirectory, SQLITE_BINDING_FILE);
  if (targetTriple === resolveNativeHostTriple()) {
    await copyFile(join(sqliteDirectory, "build", "Release", SQLITE_BINDING_FILE), destination);
    return;
  }

  const prebuild = SQLITE_PREBUILDS[targetTriple];
  const manifest = JSON.parse(await readFile(join(sqliteDirectory, "package.json"), "utf8"));
  if (manifest.version !== SQLITE_VERSION) {
    throw new Error(`${targetTriple} SQLite prebuild requires better-sqlite3 ${SQLITE_VERSION}.`);
  }
  const url = `https://github.com/WiseLibs/better-sqlite3/releases/download/v${SQLITE_VERSION}/${prebuild.archive}`;
  await withVerifiedArchive(url, prebuild.archive, prebuild.archiveChecksum, async (directory) => {
    const source = join(directory, "build", "Release", SQLITE_BINDING_FILE);
    if (isWindowsCrossBuild(targetTriple)) {
      await verifyWindowsX64Binary(source, prebuild.bindingChecksum);
    } else {
      await verifyMacosX64Binary(source, prebuild.bindingChecksum);
    }
    await copyFile(source, destination);
  });
}

/**
 * Copies verified target-native ripgrep, downloading the target npm artifact for cross-builds.
 * @returns Additional target package license notices, or an empty string for installed packages.
 */
async function prepareBundledRipgrep(deploymentDirectory, nodeModulesDirectory, targetTriple) {
  const target = RIPGREP_TARGETS[targetTriple];
  if (!target) throw new Error(`No bundled ripgrep target is configured for ${targetTriple}.`);
  const destination = join(deploymentDirectory, RIPGREP_DIRECTORY, target.binaryName);
  await mkdir(dirname(destination), { recursive: true });
  if (targetTriple !== resolveNativeHostTriple()) {
    const archiveName = `${target.packageName.slice("@vscode/".length)}-${RIPGREP_VERSION}.tgz`;
    const url = `https://registry.npmjs.org/${target.packageName}/-/${archiveName}`;
    return withVerifiedArchive(url, archiveName, target.archiveChecksum, async (directory) => {
      const packageDirectory = join(directory, "package");
      const manifest = JSON.parse(await readFile(join(packageDirectory, "package.json"), "utf8"));
      if (manifest.name !== target.packageName || manifest.version !== RIPGREP_VERSION) {
        throw new Error(
          `${targetTriple} ripgrep requires ${target.packageName}@${RIPGREP_VERSION}.`,
        );
      }
      const source = join(packageDirectory, "bin", target.binaryName);
      if (isWindowsCrossBuild(targetTriple)) {
        await verifyWindowsX64Binary(source, target.checksum);
      } else {
        await verifyMacosX64Binary(source, target.checksum);
      }
      const license = await readFile(join(packageDirectory, "LICENSE"), "utf8");
      await copyFile(source, destination);
      if (target.binaryName !== "rg.exe") await chmod(destination, 0o755);
      return `\n----- ${target.packageName}@${RIPGREP_VERSION} -----\n\nDeclared license: ${manifest.license}\n\nFile: LICENSE\n\n${license.trim()}\n`;
    });
  }
  const source = join(
    nodeModulesDirectory,
    "@vscode",
    target.packageName.slice("@vscode/".length),
    "bin",
    target.binaryName,
  );
  if ((await sha256(source).catch(() => null)) !== target.checksum) {
    throw new Error(
      `Bundled ripgrep ${RIPGREP_VERSION} checksum mismatch for ${target.packageName}.`,
    );
  }
  await copyFile(source, destination);
  if (target.binaryName !== "rg.exe") await chmod(destination, 0o755);
  return "";
}

/**
 * Extracts a pinned archive for one preparation operation and always removes extracted files.
 * @param prepare - Operation receiving the temporary extraction directory.
 * @returns The preparation result; download, checksum and extraction failures abort the release.
 */
async function withVerifiedArchive(url, archiveName, checksum, prepare) {
  const artifactPath = join(cacheDirectory, archiveName);
  await downloadVerified(url, artifactPath, checksum);
  const directory = await mkdtemp(join(cacheDirectory, "extract-"));
  try {
    run("tar", ["-xzf", artifactPath, "-C", directory]);
    return await prepare(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Rejects mismatched digests and malformed or non-x64 PE files before Windows resources are bundled. */
async function verifyWindowsX64Binary(path, expectedChecksum) {
  const content = await readFile(path);
  if (createHash("sha256").update(content).digest("hex") !== expectedChecksum) {
    throw new Error(`Windows resource checksum mismatch: ${basename(path)}.`);
  }
  if (content.length < 0x40 || content.readUInt16LE(0) !== 0x5a4d) {
    throw new Error(`Windows resource is not a PE executable: ${basename(path)}.`);
  }
  const peOffset = content.readUInt32LE(0x3c);
  if (
    peOffset < 0x40 ||
    peOffset > content.length - 26 ||
    content.readUInt32LE(peOffset) !== 0x00004550 ||
    content.readUInt16LE(peOffset + 4) !== 0x8664 ||
    content.readUInt16LE(peOffset + 24) !== 0x020b
  ) {
    throw new Error(`Windows resource is not a valid x64 PE executable: ${basename(path)}.`);
  }
}

/** Rejects mismatched digests and non-x64 Mach-O files before macOS cross-build resources are bundled. */
async function verifyMacosX64Binary(path, expectedChecksum) {
  const content = await readFile(path);
  if (createHash("sha256").update(content).digest("hex") !== expectedChecksum) {
    throw new Error(`macOS resource checksum mismatch: ${basename(path)}.`);
  }
  if (
    content.length < 32 ||
    content.readUInt32LE(0) !== 0xfeedfacf ||
    content.readUInt32LE(4) !== 0x01000007
  ) {
    throw new Error(`macOS resource is not an x64 Mach-O binary: ${basename(path)}.`);
  }
}

/** Consolidates production dependency licenses before their package directories are removed. */
async function createThirdPartyNotices(nodeModulesDirectory) {
  const packageDirectories = [];
  await collectPackageDirectories(nodeModulesDirectory, packageDirectories);
  const notices = new Map();

  for (const packageDirectory of packageDirectories) {
    const manifestPath = join(packageDirectory, "package.json");
    let manifest;
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch (error) {
      if (isMissingFile(error)) continue;
      throw error;
    }
    if (
      typeof manifest.name !== "string" ||
      typeof manifest.version !== "string" ||
      manifest.name.startsWith("@meerkat/")
    ) {
      continue;
    }

    const key = `${manifest.name}@${manifest.version}`;
    if (notices.has(key)) continue;
    const entries = await readdir(packageDirectory, { withFileTypes: true });
    const licenseFiles = entries
      .filter(
        (entry) => entry.isFile() && /^(?:licen[cs]e|copying|notice)(?:$|[._-])/i.test(entry.name),
      )
      .sort((left, right) => left.name.localeCompare(right.name));
    const licenseSections = await Promise.all(
      licenseFiles.map(async (entry) => {
        const content = await readFile(join(packageDirectory, entry.name), "utf8");
        return `File: ${entry.name}\n\n${content.trim()}`;
      }),
    );
    const declaredLicense =
      typeof manifest.license === "string" ? manifest.license : "Not declared in package.json";
    const licenseText =
      licenseSections.length > 0
        ? licenseSections.join("\n\n")
        : "No license file was included in the published package.";
    notices.set(
      key,
      [`----- ${key} -----`, `Declared license: ${declaredLicense}`, licenseText].join("\n\n"),
    );
  }

  return [
    "Meerkat Third-Party Software Notices",
    "",
    "The following notices were collected from the production dependency tree used to build this release.",
    "",
    ...[...notices.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, notice]) => notice),
    "",
  ].join("\n");
}

/** Recursively finds installed package roots, including non-hoisted nested dependencies. */
async function collectPackageDirectories(nodeModulesDirectory, packageDirectories) {
  let entries;
  try {
    entries = await readdir(nodeModulesDirectory, { withFileTypes: true });
  } catch (error) {
    if (isMissingFile(error)) return;
    throw error;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (entry.name.startsWith("@")) {
      const scopeDirectory = join(nodeModulesDirectory, entry.name);
      for (const scopedEntry of await readdir(scopeDirectory, { withFileTypes: true })) {
        if (scopedEntry.isDirectory()) {
          const packageDirectory = join(scopeDirectory, scopedEntry.name);
          packageDirectories.push(packageDirectory);
          await collectPackageDirectories(
            join(packageDirectory, "node_modules"),
            packageDirectories,
          );
        }
      }
    } else {
      const packageDirectory = join(nodeModulesDirectory, entry.name);
      packageDirectories.push(packageDirectory);
      await collectPackageDirectories(join(packageDirectory, "node_modules"), packageDirectories);
    }
  }
}

/** Rejects build-host paths, credentials and sensitive files before Tauri sees the resources. */
async function assertSafeBackendDeployment(deploymentDirectory, stagingRoot) {
  const ownedFiles = await collectOwnedDeploymentFiles(deploymentDirectory);
  const projectPaths = pathRepresentations([workspaceRoot, stagingRoot]);
  const forbiddenPaths = pathRepresentations([workspaceRoot, homedir(), stagingRoot]);

  for (const file of ownedFiles) {
    const relativePath = relative(deploymentDirectory, file).split(sep).join("/");
    if (
      relativePath.split("/").includes("node_modules") &&
      !QUICKJS_RESOURCE_FILES.has(relativePath)
    ) {
      throw new Error(`Unexpected dependency file remains in Backend deployment: ${relativePath}`);
    }
    if (isForbiddenReleaseFile(file)) {
      throw new Error(
        `Sensitive or build-only file remains in Backend deployment: ${relativePath}`,
      );
    }

    const content = await readFile(file);
    const pathsToReject = UPSTREAM_PREBUILT_BINARY_FILES.has(relativePath)
      ? projectPaths
      : forbiddenPaths;
    if (pathsToReject.some((path) => content.includes(path))) {
      throw new Error(`Build-host path remains in Backend deployment: ${relativePath}`);
    }
    if (!content.includes(0)) {
      const text = content.toString("utf8");
      if (SENSITIVE_RELEASE_CONTENT_PATTERNS.some((pattern) => pattern.test(text))) {
        throw new Error(`Credential-like content remains in Backend deployment: ${relativePath}`);
      }
    }
  }
}

async function collectOwnedDeploymentFiles(deploymentDirectory) {
  const files = [];
  await collectFiles(deploymentDirectory, files, new Set());
  return files;
}

async function collectFiles(directory, files, excludedDirectories) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!excludedDirectories.has(entry.name)) {
        await collectFiles(path, files, excludedDirectories);
      }
    } else if (entry.isFile()) {
      files.push(path);
    } else {
      throw new Error(`Backend deployment contains a non-regular entry: ${path}`);
    }
  }
}

function pathRepresentations(paths) {
  const values = new Set();
  for (const path of paths) {
    if (!path) continue;
    values.add(path);
    values.add(path.split(sep).join("/"));
    values.add(path.split(sep).join("\\"));
    values.add(JSON.stringify(path).slice(1, -1));
  }
  return [...values].filter(Boolean).map((value) => Buffer.from(value));
}

function isForbiddenReleaseFile(path) {
  const fileName = basename(path).toLowerCase();
  if (
    fileName === ".modules.yaml" ||
    fileName === ".npmrc" ||
    fileName === ".package-map.json" ||
    fileName === ".env" ||
    fileName.startsWith(".env.")
  ) {
    return true;
  }
  const extension = fileName.slice(fileName.lastIndexOf("."));
  return FORBIDDEN_RELEASE_FILE_EXTENSIONS.has(extension);
}

/**
 * Downloads and installs the target-native Node sidecar.
 *
 * @param targetTriple - Supported Tauri target triple used in the sidecar filename.
 * @param target - Node artifact metadata for the target platform.
 * @returns The absolute path of the prepared Node executable.
 */
async function prepareNodeRuntime(targetTriple, target) {
  await mkdir(cacheDirectory, { recursive: true });
  await mkdir(binaryDirectory, { recursive: true });
  const artifactName = target.artifact.replaceAll("/", "-");
  const artifactPath = join(cacheDirectory, artifactName);
  await downloadVerified(`${NODE_RELEASE_URL}/${target.artifact}`, artifactPath, target.checksum);

  const destination = join(binaryDirectory, `node-${targetTriple}${target.extension}`);
  if (target.executable) {
    const extractionDirectory = await mkdtemp(join(tmpdir(), "meerkat-node-"));
    try {
      run("tar", ["-xzf", artifactPath, "-C", extractionDirectory]);
      await copyFile(join(extractionDirectory, target.executable), destination);
    } finally {
      await rm(extractionDirectory, { recursive: true, force: true });
    }
    await chmod(destination, 0o755);
  } else {
    await copyFile(artifactPath, destination);
  }
  return destination;
}

/** @returns A promise resolved after the pinned Node license is bundled with Backend resources. */
async function prepareNodeLicense() {
  const licensePath = join(cacheDirectory, "LICENSE");
  await downloadVerified(NODE_LICENSE_URL, licensePath, NODE_LICENSE_SHA256);
  await copyFile(licensePath, join(backendResourceDirectory, "NODE-LICENSE"));
}

/**
 * Downloads a missing or invalid cache entry and verifies its pinned digest.
 *
 * @param url - Official artifact URL.
 * @param destination - Local cache path.
 * @param expectedChecksum - Lowercase SHA-256 digest pinned for this release.
 * @returns A promise resolved only when the destination matches the expected digest.
 */
async function downloadVerified(url, destination, expectedChecksum) {
  try {
    if ((await sha256(destination)) === expectedChecksum) {
      return;
    }
  } catch {
    // A missing cache entry is downloaded below.
  }

  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, await download(url));
  const actualChecksum = await sha256(destination);
  if (actualChecksum !== expectedChecksum) {
    await rm(destination, { force: true });
    throw new Error(`Checksum mismatch for ${url}.`);
  }
}

/**
 * Downloads one release asset with bounded retries for transient network failures.
 *
 * @param url - Official artifact URL.
 * @returns The complete response body.
 */
async function download(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      if (attempt < 2) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000 * 2 ** attempt));
      }
    }
  }
  throw lastError;
}

/** @param path - File to digest. @returns The lowercase SHA-256 digest. */
async function sha256(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

/** @returns A promise resolved when all required Backend runtime files are present. */
async function verifyBackendDeployment(targetTriple) {
  const ripgrepTarget = RIPGREP_TARGETS[targetTriple];
  if (!ripgrepTarget)
    throw new Error(`No bundled ripgrep target is configured for ${targetTriple}.`);
  await Promise.all([
    access(join(backendResourceDirectory, BACKEND_ENTRY_PATH)),
    access(join(backendResourceDirectory, "dist", PHOTON_WASM_FILE)),
    access(join(backendResourceDirectory, "dist", CODEMODE_WORKER_FILE)),
    access(join(backendResourceDirectory, "dist", "telemetry-worker.js")),
    ...[...QUICKJS_RESOURCE_FILES].map((file) => access(join(backendResourceDirectory, file))),
    access(join(backendResourceDirectory, "drizzle")),
    access(join(backendResourceDirectory, SQLITE_BINDING_FILE)),
    access(join(backendResourceDirectory, THIRD_PARTY_NOTICES_FILE)),
    access(join(backendResourceDirectory, RIPGREP_DIRECTORY, ripgrepTarget.binaryName)),
  ]);
  try {
    await access(join(backendResourceDirectory, "node_modules"));
    throw new Error("Bundled Backend must not contain node_modules.");
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }

  const files = await collectOwnedDeploymentFiles(backendResourceDirectory);
  if (files.length > MAX_BACKEND_RESOURCE_FILES) {
    throw new Error(
      `Bundled Backend contains ${files.length} files; expected at most ${MAX_BACKEND_RESOURCE_FILES}.`,
    );
  }
  console.info(`Bundled Backend contains ${files.length} release files.`);
}

/**
 * Starts and cleanly stops the bundled Backend with the exact Node executable shipped to users.
 * Apple Silicon-to-macOS x64 builds run the target runtime through Rosetta.
 *
 * @param nodeExecutable - Prepared target-native Node binary.
 */
async function verifyPackagedRuntime(nodeExecutable, targetTriple) {
  const ripgrepTarget = RIPGREP_TARGETS[targetTriple];
  if (!ripgrepTarget)
    throw new Error(`No bundled ripgrep target is configured for ${targetTriple}.`);
  const verificationHome = await mkdtemp(join(cacheDirectory, "runtime-verification-"));
  try {
    await new Promise((resolveVerification, rejectVerification) => {
      const entryPath = join(backendResourceDirectory, BACKEND_ENTRY_PATH);
      const child = spawn(nodeExecutable, [entryPath], {
        cwd: backendResourceDirectory,
        env: {
          ...process.env,
          HOME: verificationHome,
          USERPROFILE: verificationHome,
          MEERKAT_BACKEND_PORT: "0",
          MEERKAT_ENV: "production",
          MEERKAT_MIGRATIONS_DIRECTORY: join(backendResourceDirectory, "drizzle"),
          MEERKAT_PARENT_PID: String(process.pid),
          MEERKAT_SESSION_TOKEN: "00000000000000000000000000000000",
          MEERKAT_SQLITE_BINDING: join(backendResourceDirectory, SQLITE_BINDING_FILE),
          MEERKAT_RG_PATH: join(
            backendResourceDirectory,
            RIPGREP_DIRECTORY,
            ripgrepTarget.binaryName,
          ),
        },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      let ready = false;
      let settled = false;

      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) rejectVerification(error);
        else resolveVerification();
      };
      const timeout = setTimeout(() => {
        child.kill();
        finish(new Error("Bundled Backend runtime verification timed out."));
      }, RUNTIME_VERIFICATION_TIMEOUT_MS);

      child.stdout.on("data", (chunk) => {
        stdout = `${stdout}${chunk}`.slice(-8_192);
        if (!ready && stdout.includes(BACKEND_READY_PREFIX)) {
          ready = true;
          child.stdin.end("shutdown\n");
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr = `${stderr}${chunk}`.slice(-8_192);
      });
      child.once("error", (error) => {
        finish(error);
      });
      child.once("close", (code) => {
        if (!ready || code !== 0) {
          const diagnostic = stderr.trim() || stdout.trim() || "No Backend output was captured.";
          finish(
            new Error(
              `Bundled Backend runtime verification failed with status ${code ?? "unknown"}: ${diagnostic}`,
            ),
          );
          return;
        }
        finish();
      });
    });
  } finally {
    await rm(verificationHome, { recursive: true, force: true });
  }
}

/**
 * Runs one required release command and preserves its output.
 *
 * @param command - Executable available on the build host.
 * @param arguments_ - Exact argument vector.
 * @param cwd - Working directory used for module and workspace resolution.
 */
function run(command, arguments_, cwd = workspaceRoot) {
  const usesWindowsShell = process.platform === "win32" && !command.toLowerCase().endsWith(".exe");
  const result = spawnSync(command, arguments_, {
    cwd,
    env: process.env,
    shell: usesWindowsShell,
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status ?? "unknown"}.`);
  }
}

function isMissingFile(error) {
  return error !== null && typeof error === "object" && error.code === "ENOENT";
}

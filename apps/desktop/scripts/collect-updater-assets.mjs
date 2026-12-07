import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getReleaseAssetNames, readProductVersion } from "./release-asset-names.mjs";

const targets = {
  "macos-arm64": {
    bundleDirectory: "macos",
    suffix: ".app.tar.gz",
    copyPackage: true,
  },
  "windows-x64": {
    bundleDirectory: "nsis",
    suffix: "-setup.exe",
    // Windows NSIS 安装包已由安装包收集步骤上传，更新产物仅附带同名签名文件。
    copyPackage: false,
  },
};

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "无法整理更新产物。");
  process.exitCode = 1;
}

/** Copies Tauri updater assets and matching signatures under standardized Release filenames. */
async function main() {
  const [targetName, bundleDirectoryArgument, outputDirectoryArgument] = process.argv.slice(2);
  const target = targets[targetName];
  if (!target || !bundleDirectoryArgument || !outputDirectoryArgument) {
    throw new Error(
      "用法：collect-updater-assets.mjs <platform> <bundle-directory> <output-directory>",
    );
  }

  const version = await readProductVersion();
  const outputName = getReleaseAssetNames(version).updaters[targetName];
  const bundleDirectory = resolve(bundleDirectoryArgument, target.bundleDirectory);
  const outputDirectory = resolve(outputDirectoryArgument);
  const files = await readdir(bundleDirectory);
  const packages = files.filter((file) => file.endsWith(target.suffix));
  if (packages.length !== 1) {
    throw new Error(`预期在 ${bundleDirectory} 中找到一个 ${target.suffix} 更新包。`);
  }

  const source = join(bundleDirectory, packages[0]);
  const signature = `${source}.sig`;
  const signatureContents = await readFile(signature, "utf8").catch(() => "");
  if (!signatureContents.trim()) {
    throw new Error(`更新包缺少有效签名：${signature}`);
  }

  await mkdir(outputDirectory, { recursive: true });
  if (target.copyPackage) {
    await copyFile(source, join(outputDirectory, outputName));
  }
  await copyFile(signature, join(outputDirectory, `${outputName}.sig`));
}

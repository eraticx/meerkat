import { copyFile, mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getReleaseAssetNames, readProductVersion } from "./release-asset-names.mjs";

const targets = {
  "macos-arm64": {
    bundleDirectory: "dmg",
    suffix: ".dmg",
  },
  "windows-x64": {
    bundleDirectory: "nsis",
    suffix: "-setup.exe",
  },
};

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "无法整理安装包产物。");
  process.exitCode = 1;
}

/** Copies one Tauri installer bundle under the standardized Release filename. */
async function main() {
  const [targetName, bundleDirectoryArgument, outputDirectoryArgument] = process.argv.slice(2);
  const target = targets[targetName];
  if (!target || !bundleDirectoryArgument || !outputDirectoryArgument) {
    throw new Error(
      "用法：collect-installer-asset.mjs <platform> <bundle-directory> <output-directory>",
    );
  }

  const version = await readProductVersion();
  const outputName = getReleaseAssetNames(version).installers[targetName];
  const bundleDirectory = resolve(bundleDirectoryArgument, target.bundleDirectory);
  const outputDirectory = resolve(outputDirectoryArgument);
  const files = await readdir(bundleDirectory);
  const installers = files.filter((file) => file.endsWith(target.suffix));
  if (installers.length !== 1) {
    throw new Error(`预期在 ${bundleDirectory} 中找到一个 ${target.suffix} 安装包。`);
  }

  await mkdir(outputDirectory, { recursive: true });
  await copyFile(join(bundleDirectory, installers[0]), join(outputDirectory, outputName));
}

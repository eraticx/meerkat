import { readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const platforms = {
  "darwin-aarch64": "meerkat-macos-arm64.app.tar.gz",
  "darwin-x86_64": "meerkat-macos-x64.app.tar.gz",
  "windows-x86_64": "meerkat-windows-x64-setup.exe",
};

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "无法生成自动更新清单。");
  process.exitCode = 1;
}

/** Writes a manifest only after all three signed platform packages are present. */
async function main() {
  const outputDirectory = resolve(process.argv[2] ?? "release-assets");
  const { version } = JSON.parse(
    await readFile(resolve(import.meta.dirname, "../../..", "package.json"), "utf8"),
  );
  const tag = process.env.GITHUB_REF_NAME;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!tag || tag !== `v${version}` || !repository || !/^[^/]+\/[^/]+$/.test(repository)) {
    throw new Error("发行 tag、产品版本或 GitHub 仓库信息不匹配。");
  }

  const manifestPlatforms = {};
  for (const [platform, fileName] of Object.entries(platforms)) {
    const assetPath = join(outputDirectory, fileName);
    const signaturePath = `${assetPath}.sig`;
    if (!(await stat(assetPath).catch(() => null))?.isFile()) {
      throw new Error(`缺少 ${platform} 更新包：${fileName}`);
    }
    const signature = await readFile(signaturePath, "utf8").catch(() => "");
    if (!signature.trim()) {
      throw new Error(`缺少 ${platform} 更新签名：${fileName}.sig`);
    }

    const baseUrl = `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}`;
    manifestPlatforms[platform] = {
      signature: signature.trim(),
      url: `${baseUrl}/${encodeURIComponent(fileName)}`,
    };
  }

  const manifest = {
    version,
    notes: "",
    pub_date: new Date().toISOString(),
    platforms: manifestPlatforms,
  };
  await writeFile(join(outputDirectory, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

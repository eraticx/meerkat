import { error as logError, log } from "node:console";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import process from "node:process";

const repositoryRoot = resolve(import.meta.dirname, "..");
const packageVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

try {
  await main();
} catch (error) {
  logError(
    error instanceof Error
      ? error.message.replaceAll(repositoryRoot, "<workspace>")
      : "无法同步 workspace 版本号。",
  );
  process.exitCode = 1;
}

/** Updates the root and direct workspace package manifests without creating Git commits or tags. */
async function main() {
  const version = process.argv[2];
  if (process.argv.length !== 3 || !packageVersionPattern.test(version ?? "")) {
    throw new Error("用法：pnpm version:set <x.y.z>（例如：pnpm version:set 0.1.5）");
  }

  const manifestPaths = [join(repositoryRoot, "package.json")];
  for (const workspaceRoot of ["apps", "packages"]) {
    const entries = await readdir(join(repositoryRoot, workspaceRoot), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const packageDirectory = join(repositoryRoot, workspaceRoot, entry.name);
      const files = await readdir(packageDirectory);
      if (files.includes("package.json")) {
        manifestPaths.push(join(packageDirectory, "package.json"));
      }
    }
  }

  const manifests = await Promise.all(
    manifestPaths.map(async (path) => {
      let manifest;
      try {
        manifest = JSON.parse(await readFile(path, "utf8"));
      } catch {
        throw new Error(`无法读取或解析 ${relative(repositoryRoot, path)}。`);
      }
      if (typeof manifest.name !== "string" || typeof manifest.version !== "string") {
        throw new Error(
          `package.json 缺少有效的 name/version 字段：${relative(repositoryRoot, path)}`,
        );
      }
      return { path, manifest };
    }),
  );

  let updatedCount = 0;
  for (const { path, manifest } of manifests) {
    if (manifest.version === version) continue;
    manifest.version = version;
    await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
    updatedCount += 1;
  }

  log(`已同步 ${manifests.length} 个 package.json 至 ${version}（更新 ${updatedCount} 个）。`);
}

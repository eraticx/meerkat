import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * Reads the product SemVer string from the repository root package.json.
 *
 * @returns Non-empty product version string.
 * @throws When the root package.json does not contain a valid version.
 */
export async function readProductVersion() {
  const manifestPath = resolve(import.meta.dirname, "../../..", "package.json");
  const { version } = JSON.parse(await readFile(manifestPath, "utf8"));
  if (typeof version !== "string" || !version.trim()) {
    throw new Error("根目录 package.json 缺少有效的 version 字段。");
  }
  return version.trim();
}

/**
 * Returns standardized GitHub Release filenames for installers and updater packages.
 *
 * @param version - Product SemVer string from root package.json.
 * @returns Platform-keyed installer and updater asset filenames.
 */
export function getReleaseAssetNames(version) {
  return {
    installers: {
      "macos-arm64": `Meerkat-${version}-darwin-arm64.dmg`,
      "windows-x64": `Meerkat-${version}-win32-x64-setup.exe`,
    },
    updaters: {
      "macos-arm64": `meerkat-${version}-darwin-arm64.app.tar.gz`,
      "windows-x64": `Meerkat-${version}-win32-x64-setup.exe`,
    },
  };
}

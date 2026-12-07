import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const BASE_CONFIG_PATH = resolve(import.meta.dirname, "../src-tauri/tauri.updater.conf.json");

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "无法生成自动更新构建配置。");
  process.exitCode = 1;
}

/**
 * Generates a temporary Tauri updater overlay config containing the validated public key.
 *
 * Prints the normalized forward-slash path to stdout for `--config` forwarding across macOS and Windows.
 */
async function main() {
  const outputArgument = process.argv[2];
  if (!outputArgument) {
    throw new Error("用法：create-updater-config.mjs <output-path>");
  }

  const publicKey = validateUpdaterPublicKey(process.env.TAURI_UPDATER_PUBLIC_KEY ?? "");
  const baseConfig = JSON.parse(await readFile(BASE_CONFIG_PATH, "utf8"));
  const mergedConfig = {
    ...baseConfig,
    plugins: {
      ...(baseConfig.plugins ?? {}),
      updater: {
        ...(baseConfig.plugins?.updater ?? {}),
        pubkey: publicKey,
      },
    },
  };
  delete mergedConfig.$schema;

  const outputPath = resolve(outputArgument);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(mergedConfig, null, 2)}\n`, "utf8");
  process.stdout.write(`${outputPath.replaceAll("\\", "/")}\n`);
}

/**
 * Validates that the supplied updater public key is a base64-encoded minisign Ed25519 public key.
 *
 * @param rawValue - Raw `TAURI_UPDATER_PUBLIC_KEY` environment variable value.
 * @returns The trimmed base64 public key string accepted by both Tauri CLI and updater runtime.
 */
function validateUpdaterPublicKey(rawValue) {
  const publicKey = rawValue.trim();
  if (!publicKey) {
    throw new Error("缺少 TAURI_UPDATER_PUBLIC_KEY，无法生成自动更新配置。");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(publicKey) || publicKey.length % 4 !== 0) {
    throw new Error("TAURI_UPDATER_PUBLIC_KEY 不是有效的单行 Base64 字符串。");
  }

  const decodedText = Buffer.from(publicKey, "base64").toString("utf8");
  const lines = decodedText
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length !== 2 || !lines[0].startsWith("untrusted comment:")) {
    throw new Error("TAURI_UPDATER_PUBLIC_KEY 不是有效的 minisign 公钥内容。");
  }

  const rawKey = Buffer.from(lines[1], "base64");
  if (rawKey.length !== 42 || rawKey[0] !== 0x45 || rawKey[1] !== 0x64) {
    throw new Error("TAURI_UPDATER_PUBLIC_KEY 的 Ed25519 公钥载荷无效。");
  }

  return publicKey;
}

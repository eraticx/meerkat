import { basename } from "node:path";

/** 操作风险审批原因：目标路径属于敏感文件或凭证。 */
export const SENSITIVE_PATH_REASON = "目标路径涉及敏感配置文件或凭证。";

const SENSITIVE_BASENAME_EXACT = new Set([
  ".env",
  ".envrc",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".htpasswd",
]);

const SENSITIVE_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".pkcs12",
  ".p12",
  ".crt",
  ".cer",
  ".der",
  ".pfx",
]);

const SENSITIVE_KEY_PREFIXES = ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"];

/** grep 搜索默认排除的敏感文件 glob 规则列表。 */
export const DEFAULT_SENSITIVE_GLOBS: readonly string[] = [
  "!**/.env*",
  "!**/.envrc",
  "!**/.npmrc",
  "!**/.pypirc",
  "!**/.netrc",
  "!**/.htpasswd",
  "!**/*.pem",
  "!**/*.key",
  "!**/*.pkcs12",
  "!**/*.p12",
  "!**/*.crt",
  "!**/*.cer",
  "!**/*.der",
  "!**/*.pfx",
  "!**/id_rsa*",
  "!**/id_ed25519*",
  "!**/id_ecdsa*",
  "!**/id_dsa*",
];

/**
 * 判定目标路径是否命中工作区内的敏感环境配置、私钥证书或认证配置。
 *
 * @param targetPath - 待检测的相对或绝对路径。
 * @returns 若属于敏感路径返回 true，否则返回 false。
 */
export function isSensitivePath(targetPath: string): boolean {
  if (!targetPath || typeof targetPath !== "string") return false;
  let candidate = targetPath.trim();
  if (!candidate) return false;

  if (candidate.startsWith("-")) {
    const equalsIndex = candidate.indexOf("=");
    if (equalsIndex >= 0) {
      candidate = candidate.slice(equalsIndex + 1).trim();
    }
  }

  const fileName = basename(candidate).toLowerCase();
  if (SENSITIVE_BASENAME_EXACT.has(fileName)) return true;
  if (fileName.startsWith(".env.") || fileName.endsWith(".env")) return true;

  for (const prefix of SENSITIVE_KEY_PREFIXES) {
    if (fileName === prefix || fileName.startsWith(`${prefix}.`)) return true;
  }

  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex > 0) {
    const ext = fileName.slice(dotIndex);
    if (SENSITIVE_EXTENSIONS.has(ext)) return true;
  }

  return false;
}

/**
 * 判定 glob 模式是否显式包含敏感文件（如 *.env、*.key、id_rsa 等）。
 *
 * @param glob - 用户或模型提供的 glob 过滤字符串。
 * @returns 若显式包含敏感文件特征返回 true，否则返回 false。
 */
export function isSensitiveGlob(glob: string | undefined): boolean {
  if (!glob || typeof glob !== "string") return false;
  const lower = glob.toLowerCase();
  if (lower.includes(".env") || lower.includes(".envrc")) return true;
  if (lower.includes(".npmrc") || lower.includes(".pypirc") || lower.includes(".netrc"))
    return true;
  for (const ext of SENSITIVE_EXTENSIONS) {
    if (lower.includes(ext)) return true;
  }
  for (const prefix of SENSITIVE_KEY_PREFIXES) {
    if (lower.includes(prefix)) return true;
  }
  return false;
}

/**
 * 遍历检查命令参数是否包含直接指向敏感配置文件的路径。
 *
 * @param command - 单个解析出的参数序列。
 * @returns 若发现敏感路径参数返回 true。
 */
export function commandHasSensitiveArguments(command: readonly string[]): boolean {
  for (const argument of command.slice(1)) {
    if (argument === "--") continue;
    if (argument.startsWith("-")) {
      const equalsIndex = argument.indexOf("=");
      if (equalsIndex >= 0) {
        const optionValue = argument.slice(equalsIndex + 1);
        if (optionValue && isSensitivePath(optionValue)) return true;
      }
      continue;
    }
    if (isSensitivePath(argument)) return true;
  }
  return false;
}

/**
 * 遍历一组命令，检查是否任意命令的参数指向敏感文件。
 *
 * @param commands - 一组命令序列。
 * @returns 若任意命令包含敏感参数返回 true。
 */
export function commandsHaveSensitiveArguments(commands: readonly (readonly string[])[]): boolean {
  for (const command of commands) {
    if (commandHasSensitiveArguments(command)) return true;
  }
  return false;
}

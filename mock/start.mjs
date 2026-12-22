import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { promisify } from "node:util";

import { createMiniMaxH3VideoMock } from "./model-providers/video/minimax-h3/index.mjs";
import { createOpenAIVideosMock } from "./model-providers/video/openai-videos/index.mjs";

const host = "127.0.0.1";
const port = 16_768;
const origin = `https://${host}:${port}`;
const workspace = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const run = promisify(execFile);

/**
 * 签发本次启动专用的证书，将其和调用者已有的额外 CA 写入 Backend 信任文件。
 * @param {string} directory 仅本次启动使用的临时目录。
 * @returns {Promise<{key: Buffer, cert: Buffer, caPath: string}>} HTTPS 密钥、证书和信任文件路径。
 */
async function createMockTls(directory) {
  const keyPath = join(directory, "key.pem");
  const certPath = join(directory, "cert.pem");
  const caPath = join(directory, "ca.pem");
  try {
    await run(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-sha256",
        "-nodes",
        "-days",
        "2",
        "-subj",
        `/CN=${host}`,
        "-addext",
        `subjectAltName=IP:${host}`,
        "-addext",
        "basicConstraints=critical,CA:FALSE",
        "-keyout",
        keyPath,
        "-out",
        certPath,
      ],
      { timeout: 10_000, windowsHide: true },
    );
  } catch (error) {
    const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
    throw new Error(
      missing ? "请确保 openssl 命令可用。" : "本地证书生成失败，请检查 openssl 是否支持 -addext。",
      { cause: error },
    );
  }
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  const existingCa = process.env.NODE_EXTRA_CA_CERTS;
  const extra = existingCa
    ? await readFile(resolve(existingCa), "utf8").catch((cause) => {
        throw new Error("无法读取 NODE_EXTRA_CA_CERTS 指定的证书。", { cause });
      })
    : "";
  await writeFile(
    caPath,
    `${cert.toString("utf8")}
${extra}`,
  );
  return { key, cert, caPath };
}

/**
 * 启动回环 HTTPS Mock，失败时释放本次启动创建的临时文件。
 * @returns {Promise<{ caPath: string; close: () => Promise<void> }>} Backend 信任文件和关闭函数。
 * @throws 证书、样片或监听端口无法准备时抛出。
 */
async function startMock() {
  const directory = await mkdtemp(join(tmpdir(), "meerkat-mock-"));
  /** @type {import("node:https").Server | undefined} */
  let server;
  const close = async () => {
    try {
      if (server?.listening) {
        const closed = once(server, "close");
        server.close();
        server.closeAllConnections();
        await closed;
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };

  try {
    const { key, cert, caPath } = await createMockTls(directory);
    // 两套视频协议共用一个端口：先匹配 OpenAI Videos，再匹配 MiniMax H3 V2。
    const handlers = [await createOpenAIVideosMock(origin), await createMiniMaxH3VideoMock(origin)];
    server = createServer({ key, cert }, (request, response) => {
      void (async () => {
        for (const handle of handlers) {
          await handle(request, response);
          if (response.writableEnded || response.headersSent) return;
        }
        response.writeHead(404).end();
      })().catch(() => {
        if (response.destroyed) return;
        if (response.headersSent) response.destroy();
        else response.writeHead(500).end();
      });
    });
    server.listen(port, host);
    await once(server, "listening");
    return { caPath, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** @param {unknown} error 启动异常。仅显示简短原因，避免将文件路径写入终端。 */
function startupErrorMessage(error) {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (code === "EADDRINUSE") return `本地 Mock 端口 ${port} 已被占用。`;
  if (typeof code === "string") return `启动失败（${code}）。`;
  return error instanceof Error ? error.message : "启动失败。";
}

/** 拉起 Turbo 开发任务，并在桌面开发环境退出后关闭 Mock。 */
async function main() {
  const args = process.argv.slice(2);
  const turboArgs = args.filter((arg) => arg !== "--no-mock");
  const inspectOnly = turboArgs.some((arg) =>
    /^(?:-h|--help|--dry(?:-run)?|--graph)(?:=|$)/u.test(arg),
  );
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let turbo;
  /** @type {Awaited<ReturnType<typeof startMock>> | undefined} */
  let mock;
  let interrupted = false;
  const stop = () => {
    if (interrupted) return;
    interrupted = true;
    // Unix 上 Turbo 包装进程会转发 SIGTERM。Windows 的 Ctrl+C 由 Turbo 自己处理。
    if (process.platform !== "win32") turbo?.kill("SIGTERM");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    if (!args.includes("--no-mock") && !inspectOnly) {
      try {
        mock = await startMock();
      } catch (error) {
        if (!interrupted) {
          process.stderr.write(`[mock] ${startupErrorMessage(error)} 本次继续启动桌面开发环境。\n`);
        }
      }
    }
    if (interrupted) return;
    if (mock) {
      process.stdout.write(
        `[mock] 视频 API 已启动 ${origin}/v1/videos（OpenAI Videos）与 ${origin}/v2（MiniMax H3）\n`,
      );
    }

    const env = { ...process.env, ...(mock ? { NODE_EXTRA_CA_CERTS: mock.caPath } : {}) };
    if (!inspectOnly && (process.platform === "darwin" || process.platform === "win32")) {
      // Desktop and its external dev Backend share a private, per-launch vault capability.
      env.MEERKAT_MCP_VAULT_PORT = "16770";
      env.MEERKAT_MCP_VAULT_CAPABILITY = randomBytes(32).toString("hex");
    }
    turbo = spawn(
      process.execPath,
      [require.resolve("turbo"), "run", "tauri:dev", "--filter=@meerkat/desktop", ...turboArgs],
      { cwd: workspace, env, stdio: "inherit" },
    );
    const [code] = await once(turbo, "close");
    if (!interrupted) process.exitCode = code ?? 1;
  } catch (error) {
    if (!interrupted) {
      process.stderr.write(`[dev] ${startupErrorMessage(error)}\n`);
      process.exitCode = 1;
    }
  } finally {
    try {
      await mock?.close();
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }
}

await main();

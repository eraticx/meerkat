import type { Buffer } from "node:buffer";

import { createModelFetch } from "./fetch.js";
import { readVideoResponseBytes, VideoProviderError } from "./video-transport.js";

/** 上游视频任务；只保留查询和下载所需字段，不转发供应商原始响应。 */
export interface ProviderVideoJob {
  readonly id: string;
  readonly status: "queued" | "in_progress" | "completed" | "failed";
  readonly progress: number | null;
}

/**
 * OpenAI Videos 协议客户端；创建只发一次 POST，查询与下载均不重放生成。
 * @param connection - API 根地址或完整 /videos 地址及可选凭证；不接受 URL 内嵌凭证或查询参数。
 * @returns 独立的连接快照；鉴权仅发往所配置的 API，禁止自动重定向。
 */
export function createOpenAIVideosClient(connection: {
  baseURL: string;
  apiKey?: string | undefined;
}) {
  const endpoint = new URL(connection.baseURL);
  if (
    !["http:", "https:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw new VideoProviderError("INVALID_RESPONSE");
  const path = endpoint.pathname.replace(/\/+$/, "");
  endpoint.pathname = path.endsWith("/videos") ? path : `${path}/videos`;
  const fetchRequest = createModelFetch({ timeoutMs: 120_000 });
  const headers = connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {};

  async function send(suffix: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    let response: Response;
    try {
      response = await fetchRequest(`${endpoint.href}${suffix}`, {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new VideoProviderError("NETWORK_ERROR");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new VideoProviderError("HTTP_ERROR", response.status);
    }
    return response;
  }

  async function readJob(response: Response): Promise<ProviderVideoJob> {
    const bytes = await readVideoResponseBytes(response, 1024 * 1024);
    try {
      const value: unknown = JSON.parse(bytes.toString("utf8"));
      if (!value || typeof value !== "object") throw new Error();
      const job = value as Record<string, unknown>;
      if (
        typeof job["id"] !== "string" ||
        !/^[a-zA-Z0-9_-]{1,256}$/.test(job["id"]) ||
        !["queued", "in_progress", "completed", "failed"].includes(String(job["status"]))
      )
        throw new Error();
      return {
        id: job["id"],
        status: job["status"] as ProviderVideoJob["status"],
        progress:
          typeof job["progress"] === "number" && Number.isFinite(job["progress"])
            ? Math.max(0, Math.min(100, job["progress"]))
            : null,
      };
    } catch {
      throw new VideoProviderError("INVALID_RESPONSE");
    }
  }

  return {
    /** 规范化端点可持久化用于重启后的连接比对，不包含 API Key。 */
    endpoint: endpoint.href,
    /** 提交文生视频或单张首帧图生视频；时长和尺寸原样发送，由服务商决定支持范围。 */
    async create(input: {
      model: string;
      prompt: string;
      seconds: number;
      size: string;
      reference?: { data: Uint8Array; mediaType: string };
    }): Promise<ProviderVideoJob> {
      const body = new FormData();
      body.set("model", input.model);
      body.set("prompt", input.prompt);
      body.set("seconds", String(input.seconds));
      body.set("size", input.size);
      if (input.reference) {
        const extension =
          input.reference.mediaType === "image/jpeg" ? "jpg" : input.reference.mediaType.slice(6);
        body.set(
          "input_reference",
          new Blob([new Uint8Array(input.reference.data)], { type: input.reference.mediaType }),
          `reference.${extension}`,
        );
      }
      return readJob(await send("", { method: "POST", body }, 120_000));
    },
    /** 查询原任务；返回 ID 必须与请求相同，避免把其他任务结果误绑定。 */
    async retrieve(id: string): Promise<ProviderVideoJob> {
      const job = await readJob(
        await send(`/${encodeURIComponent(id)}`, { method: "GET" }, 30_000),
      );
      if (job.id !== id) throw new VideoProviderError("INVALID_RESPONSE");
      return job;
    },
    /** 限时、限大小下载原任务的 MP4 字节；不会向结果 URL 或重定向地址转发凭证。 */
    async download(id: string, maxBytes: number): Promise<Buffer> {
      return readVideoResponseBytes(
        await send(`/${encodeURIComponent(id)}/content`, { method: "GET" }, 120_000),
        maxBytes,
      );
    },
  };
}

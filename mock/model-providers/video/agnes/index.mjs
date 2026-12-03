import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";

const MODEL = "agnes-video-2.5-flash";
const MAX_REQUEST_BYTES = 21 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ASPECT_RATIOS = new Set(["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"]);

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {{ taskId: string, scenario: string | undefined, polls: number, rateLimited: boolean }} VideoJob */

/**
 * 加载样片并创建画布使用的 Agnes HTTP 处理器。任务状态随 Mock 进程结束释放。
 * @param {string} origin Mock 的 HTTPS 来源，用于构造同源下载地址。
 * @returns {Promise<(request: IncomingMessage, response: ServerResponse) => Promise<void>>} 视频接口处理器，放行未匹配的请求。
 * @throws 样片无法读取时拒绝启动。
 */
export async function createAgnesVideoMock(origin) {
  const sample = await readFile(new URL("./sample.mp4", import.meta.url));
  /** @type {Map<string, VideoJob>} */
  const jobs = new Map();

  return async (request, response) => {
    const url = new URL(request.url ?? "/", origin);
    const { pathname } = url;
    const { method } = request;
    const asset = /^\/assets\/agnes\/([a-f0-9-]+)\.mp4$/u.exec(pathname);
    if (method === "GET" && asset) {
      const job = jobs.get(asset[1]);
      if (!job || job.polls < 4) return sendJson(response, 404, { detail: "Video not found" });
      if (request.headers.authorization) {
        return sendJson(response, 400, { detail: "Video download does not accept authorization" });
      }
      if (job.scenario === "download-fail") {
        return sendJson(response, 503, { detail: "Video temporarily unavailable" });
      }
      response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": sample.length });
      response.end(sample);
      return;
    }
    const create = method === "POST" && pathname === "/v1/videos";
    const query = method === "GET" && pathname === "/agnesapi";
    if (!create && !query) return;
    if (request.headers.authorization !== "Bearer mock") {
      request.resume();
      return sendJson(response, 401, { detail: "Invalid mock API key" });
    }

    if (create) {
      if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
        request.resume();
        return sendJson(response, 415, { detail: "Expected application/json" });
      }
      const body = await readJson(request);
      if (body === undefined) return sendJson(response, 413, { detail: "Request body too large" });
      if (!body) return sendJson(response, 400, { detail: "Invalid JSON object" });
      const { prompt } = body;
      if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 32_000) {
        return sendJson(response, 400, { detail: "Invalid prompt" });
      }
      const detail = validateRequest(body);
      if (detail) return sendJson(response, 400, { detail });
      const scenario = /^\[mock:(queue-full|rate-limit|download-fail)\](?:\r?\n|$)/u.exec(
        prompt,
      )?.[1];
      if (scenario === "queue-full") {
        return sendJson(response, 503, { code: "video_queue_full", detail: "Video queue is full" });
      }
      const videoId = randomUUID();
      const taskId = `task_${randomUUID()}`;
      jobs.set(videoId, { taskId, scenario, polls: 0, rateLimited: false });
      return sendJson(response, 200, { video_id: videoId, task_id: taskId, status: "pending" });
    }

    const videoId = url.searchParams.get("video_id") ?? "";
    const job = jobs.get(videoId);
    if (!job || url.searchParams.get("model_name") !== MODEL) {
      return sendJson(response, 404, { detail: "Video task not found" });
    }
    if (job.scenario === "rate-limit" && !job.rateLimited) {
      job.rateLimited = true;
      // 超过 Backend 首次重试的默认等待时间，便于观察 Retry-After 是否生效。
      response.setHeader("Retry-After", "6");
      return sendJson(response, 429, { detail: "Too many requests" });
    }
    const identity = { video_id: videoId, task_id: job.taskId };
    job.polls++;
    if (job.polls === 1) {
      return sendJson(response, 200, { ...identity, status: "pending", progress: 0 });
    }
    if (job.polls < 4) {
      return sendJson(response, 200, {
        ...identity,
        status: "in_progress",
        progress: job.polls === 2 ? 35 : 70,
      });
    }
    return sendJson(response, 200, {
      ...identity,
      status: "completed",
      progress: 100,
      url: `${origin}/assets/agnes/${videoId}.mp4`,
    });
  };
}

/**
 * @param {IncomingMessage} request 创建请求。
 * @returns {Promise<Record<string, unknown> | null | undefined>} JSON 对象。无效时返回 null，超出正文上限时返回 undefined。
 */
async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > MAX_REQUEST_BYTES) {
      request.resume();
      return undefined;
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/**
 * @param {Record<string, unknown>} body 画布提交的文生或 PNG 首帧参数。
 * @returns {string | null} 参数错误的公开说明。校验通过时返回 null。
 */
function validateRequest(body) {
  if (body.model !== MODEL) return "Unsupported model";
  if (
    body.seconds !== undefined &&
    (typeof body.seconds !== "string" || !/^(?:[4-9]|1[0-2])$/u.test(body.seconds))
  )
    return "seconds must be a string between 4 and 12";
  const { size = "720P", n = 1, aspect_ratio: aspectRatio = "16:9" } = body;
  if (size !== "720P" || n !== 1) return "Expected 720P and n=1";
  if (body.mode === "text") {
    return typeof aspectRatio === "string" &&
      ASPECT_RATIOS.has(aspectRatio) &&
      body.first_frame === undefined
      ? null
      : "Invalid text mode parameters";
  }
  if (
    body.mode !== "keyframe" ||
    body.aspect_ratio !== undefined ||
    !isPngDataUrl(body.first_frame)
  ) {
    return "Keyframe mode requires a PNG Data URI and an omitted aspect_ratio";
  }
  return null;
}

/** @param {unknown} value 首帧字段。 */
function isPngDataUrl(value) {
  const prefix = "data:image/png;base64,";
  if (typeof value !== "string" || !value.startsWith(prefix)) return false;
  const base64 = value.slice(prefix.length);
  const data = Buffer.from(base64, "base64");
  if (
    data.length < 33 ||
    data.length >= 15_000_000 ||
    !data.subarray(0, 8).equals(PNG_SIGNATURE) ||
    data.toString("ascii", 12, 16) !== "IHDR" ||
    data.toString("base64") !== base64
  )
    return false;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  return width >= 256 && width <= 5760 && height >= 256 && height <= 5760;
}

/**
 * @param {ServerResponse} response 当前请求的响应。
 * @param {number} status HTTP 状态码。
 * @param {Record<string, unknown>} body 模拟供应商的 JSON 正文。
 */
function sendJson(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";

const MODEL_RESOLUTIONS = new Map([
  ["MiniMax-H3", new Set(["480P", "768P", "2K"])],
  ["MiniMax-H3-Highspeed", new Set(["480P", "768P"])],
  ["MiniMax-H3-Lite", new Set(["480P", "768P"])],
]);
const MAX_REQUEST_BYTES = 34 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ASPECT_RATIOS = new Set(["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"]);

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/**
 * @typedef {{
 *   model: string;
 *   resolution: string;
 *   duration: number;
 *   ratio: string;
 *   createdAt: number;
 *   scenario: string | undefined;
 *   polls: number;
 *   rateLimited: boolean;
 * }} VideoJob
 */

/**
 * 加载样片并创建画布使用的 MiniMax H3 V2 HTTP 处理器。任务状态随 Mock 进程结束释放。
 * @param {string} origin Mock 的 HTTPS 来源，用于构造同源下载地址。
 * @returns {Promise<(request: IncomingMessage, response: ServerResponse) => Promise<void>>} 视频接口处理器，放行未匹配的请求。
 * @throws 样片无法读取时拒绝启动。
 */
export async function createMiniMaxH3VideoMock(origin) {
  const sample = await readFile(new URL("./sample.mp4", import.meta.url));
  /** @type {Map<string, VideoJob>} */
  const jobs = new Map();

  return async (request, response) => {
    const url = new URL(request.url ?? "/", origin);
    const { pathname } = url;
    const { method } = request;
    const asset = /^\/assets\/minimax-h3\/([a-f0-9-]+)\.mp4$/u.exec(pathname);
    if (method === "GET" && asset) {
      const job = jobs.get(asset[1]);
      if (!job || job.polls < 3)
        return sendError(response, 404, "not_found_error", "Video not found");
      if (request.headers.authorization) {
        return sendError(
          response,
          400,
          "bad_request_error",
          "Video download does not accept authorization",
        );
      }
      if (job.scenario === "download-fail") {
        return sendError(response, 503, "server_error", "Video temporarily unavailable");
      }
      response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": sample.length });
      response.end(sample);
      return;
    }

    const create = method === "POST" && pathname === "/v2/video_generation";
    const queryMatch =
      method === "GET"
        ? /^\/v2\/query\/video_generation\/([A-Za-z0-9_-]{1,256})$/u.exec(pathname)
        : null;
    if (!create && !queryMatch) return;
    if (request.headers.authorization !== "Bearer mock") {
      request.resume();
      return sendError(response, 401, "authorized_error", "Invalid mock API key");
    }

    if (create) {
      if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
        request.resume();
        return sendError(response, 415, "bad_request_error", "Expected application/json");
      }
      const body = await readJson(request);
      if (body === undefined)
        return sendError(response, 413, "bad_request_error", "Request body too large");
      if (!body) return sendError(response, 400, "bad_request_error", "Invalid JSON object");
      const validated = validateRequest(body);
      if ("error" in validated) {
        return sendError(response, 400, "bad_request_error", validated.error);
      }
      const scenario = /^\[mock:(rate-limit|download-fail|task-fail)\](?:\r?\n|$)/u.exec(
        validated.prompt,
      )?.[1];
      const taskId = randomUUID();
      jobs.set(taskId, {
        model: validated.model,
        resolution: validated.resolution,
        duration: validated.duration,
        ratio: validated.ratio,
        createdAt: Math.floor(Date.now() / 1000),
        scenario,
        polls: 0,
        rateLimited: false,
      });
      return sendJson(response, 200, { task_id: taskId });
    }

    const taskId = queryMatch[1];
    const job = jobs.get(taskId);
    if (!job) {
      return sendError(response, 400, "bad_request_error", "invalid task_id");
    }
    if (job.scenario === "rate-limit" && !job.rateLimited) {
      job.rateLimited = true;
      // 超过常规轮询间隔，便于观察 Retry-After 是否生效。
      response.setHeader("Retry-After", "12");
      return sendError(response, 429, "rate_limit_error", "rate limit, please retry later");
    }
    job.polls++;
    const baseTask = {
      id: taskId,
      model: job.model,
      created_at: job.createdAt,
      updated_at: Math.floor(Date.now() / 1000),
      resolution: job.resolution,
      duration: job.duration,
      ratio: job.ratio,
      task_type: "generation",
      modality: "video",
    };
    if (job.polls === 1) {
      return sendJson(response, 200, { task: { ...baseTask, status: "queued" } });
    }
    if (job.polls === 2) {
      return sendJson(response, 200, { task: { ...baseTask, status: "running" } });
    }
    if (job.scenario === "task-fail") {
      return sendJson(response, 200, {
        task: {
          ...baseTask,
          status: "failed",
          error: { code: "1026", message: "mock video generation failed" },
        },
      });
    }
    return sendJson(response, 200, {
      task: {
        ...baseTask,
        status: "succeeded",
        content: { url: `${origin}/assets/minimax-h3/${taskId}.mp4` },
      },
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
 * @param {Record<string, unknown>} body 画布提交的 MiniMax H3 V2 文生或 PNG 首帧参数。
 * @returns {{ model: string; resolution: string; duration: number; ratio: string; prompt: string } | { error: string }} 校验通过的参数或错误说明。
 */
function validateRequest(body) {
  const model = body.model;
  if (typeof model !== "string" || !MODEL_RESOLUTIONS.has(model)) {
    return { error: "Unsupported model" };
  }
  const allowedResolutions = MODEL_RESOLUTIONS.get(model);
  if (typeof body.resolution !== "string" || !allowedResolutions?.has(body.resolution)) {
    return { error: "Unsupported resolution for model" };
  }
  const duration = body.duration;
  if (
    typeof duration !== "number" ||
    !Number.isInteger(duration) ||
    duration < 4 ||
    duration > 15
  ) {
    return { error: "duration must be an integer between 4 and 15" };
  }
  if (!Array.isArray(body.content) || body.content.length < 1 || body.content.length > 2) {
    return { error: "content must contain text and optional first_frame image" };
  }
  const [first, second] = body.content;
  if (
    !isObject(first) ||
    first.type !== "text" ||
    typeof first.text !== "string" ||
    !first.text.trim() ||
    [...first.text].length > 7_000
  ) {
    return { error: "content must include a non-empty text prompt up to 7000 characters" };
  }
  if (second === undefined) {
    if (typeof body.ratio !== "string" || !ASPECT_RATIOS.has(body.ratio)) {
      return { error: "text-to-video requires a concrete aspect ratio" };
    }
    return {
      model,
      resolution: body.resolution,
      duration,
      ratio: body.ratio,
      prompt: first.text,
    };
  }
  if (
    !isObject(second) ||
    second.type !== "image_url" ||
    (second.role !== undefined && second.role !== "first_frame") ||
    !isObject(second.image_url) ||
    !isPngDataUrl(second.image_url.url)
  ) {
    return { error: "first-frame mode requires a valid PNG Data URI with role=first_frame" };
  }
  if (
    body.ratio !== undefined &&
    body.ratio !== "adaptive" &&
    (typeof body.ratio !== "string" || !ASPECT_RATIOS.has(body.ratio))
  ) {
    return { error: "Invalid ratio" };
  }
  return {
    model,
    resolution: body.resolution,
    duration,
    ratio: "16:9",
    prompt: first.text,
  };
}

/** @param {unknown} value */
function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} value 首帧 Data URI。 */
function isPngDataUrl(value) {
  const prefix = "data:image/png;base64,";
  if (typeof value !== "string" || !value.startsWith(prefix)) return false;
  const base64 = value.slice(prefix.length);
  const data = Buffer.from(base64, "base64");
  if (
    data.length < 33 ||
    data.length > 24 * 1024 * 1024 ||
    !data.subarray(0, 8).equals(PNG_SIGNATURE) ||
    data.toString("ascii", 12, 16) !== "IHDR" ||
    data.toString("base64") !== base64
  )
    return false;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  const aspect = width / height;
  return (
    width >= 256 &&
    width <= 5760 &&
    height >= 256 &&
    height <= 5760 &&
    aspect >= 0.4 &&
    aspect <= 2.5
  );
}

/**
 * @param {ServerResponse} response 当前请求的响应。
 * @param {number} status HTTP 状态码。
 * @param {string} type MiniMax 错误类型。
 * @param {string} message 错误描述。
 */
function sendError(response, status, type, message) {
  sendJson(response, status, {
    type: "error",
    error: { type, message, http_code: String(status) },
  });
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

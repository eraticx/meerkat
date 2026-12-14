import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";

const MAX_REQUEST_BYTES = 34 * 1024 * 1024;
const MAX_PROMPT_CHARACTERS = 32_000;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const SECONDS_PATTERN = /^(?:[1-9]|[12][0-9]|30)$/u;
const SIZES = new Set([
  "1280x720",
  "720x1280",
  "1344x768",
  "768x1344",
  "1792x1024",
  "1024x1792",
  "1920x1080",
  "1080x1920",
  "1024x1024",
]);

/** @typedef {{seconds: string; size: string}} VideoParameters */

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/**
 * @typedef {{
 *   model: string;
 *   parameters: VideoParameters;
 *   createdAt: number;
 *   scenario: string | undefined;
 *   polls: number;
 *   rateLimited: boolean;
 * }} VideoJob
 */

/**
 * 加载样片并创建画布使用的 OpenAI Videos（`/v1/videos`）HTTP 处理器。任务状态随 Mock 进程结束释放。
 * @param {string} origin Mock 的 HTTPS 来源。
 * @returns {Promise<(request: IncomingMessage, response: ServerResponse) => Promise<void>>} 视频接口处理器，放行未匹配的请求。
 * @throws 样片无法读取时拒绝启动。
 */
export async function createOpenAIVideosMock(origin) {
  const sample = await readFile(new URL("./sample.mp4", import.meta.url));
  /** @type {Map<string, VideoJob>} */
  const jobs = new Map();

  return async (request, response) => {
    const url = new URL(request.url ?? "/", origin);
    const { pathname } = url;
    const { method } = request;
    const create = method === "POST" && pathname === "/v1/videos";
    const taskMatch =
      method === "GET"
        ? /^\/v1\/videos\/([A-Za-z0-9_-]{1,256})(\/content)?$/u.exec(pathname)
        : null;
    if (!create && !taskMatch) return;
    if (request.headers.authorization !== "Bearer mock") {
      request.resume();
      return sendError(response, 401, "invalid_api_key", "Incorrect API key provided");
    }

    if (create) {
      const body = await readBody(request);
      if (body === undefined)
        return sendError(response, 413, "invalid_request_error", "Request body too large");
      const parsed = parseRequest(body, request.headers["content-type"] ?? "");
      if (!parsed) {
        return sendError(response, 400, "invalid_request_error", "Expected application/json");
      }
      const validated = validateRequest(parsed);
      if ("error" in validated) {
        return sendError(response, 400, validated.code, validated.error);
      }
      const scenario = /^\[mock:(rate-limit|download-fail|task-fail)\](?:\r?\n|$)/u.exec(
        validated.prompt,
      )?.[1];
      const id = `video_${randomUUID().replaceAll("-", "")}`;
      jobs.set(id, {
        model: validated.model,
        parameters: validated.parameters,
        createdAt: Math.floor(Date.now() / 1000),
        scenario,
        polls: 0,
        rateLimited: false,
      });
      return sendJson(response, 200, videoObject(id, jobs.get(id), "queued", 0));
    }

    const [, taskId, content] = taskMatch;
    const job = jobs.get(taskId);
    if (!job) return sendError(response, 404, "not_found", "Video not found");

    if (content) {
      if (job.polls < 3) return sendError(response, 404, "not_found", "Video content not ready");
      if (job.scenario === "download-fail") {
        return sendError(response, 503, "server_error", "Video temporarily unavailable");
      }
      response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": sample.length });
      response.end(sample);
      return;
    }

    if (job.scenario === "rate-limit" && !job.rateLimited) {
      job.rateLimited = true;
      // 超过常规轮询间隔，便于观察 Retry-After 是否生效。
      response.setHeader("Retry-After", "12");
      return sendError(response, 429, "rate_limit_error", "Rate limit reached, please retry later");
    }
    job.polls++;
    if (job.polls === 1) return sendJson(response, 200, videoObject(taskId, job, "queued", 0));
    if (job.polls === 2)
      return sendJson(response, 200, videoObject(taskId, job, "in_progress", 50));
    if (job.scenario === "task-fail") {
      return sendJson(response, 200, {
        ...videoObject(taskId, job, "failed", 50),
        error: { code: "mock_generation_failed", message: "mock video generation failed" },
      });
    }
    return sendJson(response, 200, videoObject(taskId, job, "completed", 100));
  };
}

/**
 * @param {string} id 任务 ID。
 * @param {VideoJob} job 已创建的任务。
 * @param {string} status 任务状态。
 * @param {number} progress 进度百分比。
 */
function videoObject(id, job, status, progress) {
  return {
    id,
    object: "video",
    created_at: job.createdAt,
    status,
    progress,
    model: job.model,
    ...job.parameters,
    error: null,
  };
}

/**
 * @param {IncomingMessage} request 创建请求。
 * @returns {Promise<Buffer | undefined>} 请求正文；超出正文上限时返回 undefined。
 */
async function readBody(request) {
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
  return Buffer.concat(chunks, length);
}

/**
 * 解析 JSON 创建请求并保留原始字段类型。
 * @param {Buffer} body 已限制大小的创建请求正文。
 * @param {string} contentType 请求的 Content-Type。
 * @returns {{fields: Record<string, unknown>} | null} 无效格式返回 null。
 */
function parseRequest(body, contentType) {
  const type = contentType.split(";")[0].trim();
  if (type !== "application/json") return null;
  try {
    const fields = JSON.parse(body.toString("utf8"));
    return fields && typeof fields === "object" && !Array.isArray(fields) ? { fields } : null;
  } catch {
    return null;
  }
}

/**
 * 解码 PNG Base64 Data URL；超出大小或编码无效时返回 null。
 * @param {unknown} value 请求中的 input_reference 字段。
 * @returns {Buffer | null} 解码后的字节。
 */
function decodePngDataUrl(value) {
  const prefix = "data:image/png;base64,";
  if (typeof value !== "string" || !value.startsWith(prefix)) return null;
  const encoded = value.slice(prefix.length);
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded) || encoded.length % 4 !== 0) return null;
  const frame = Buffer.from(encoded, "base64");
  return frame.length <= 24 * 1024 * 1024 ? frame : null;
}

/**
 * 只接收一套完整的创建参数，检查字段类型和首帧 Data URL 约束。模型可用子集由画布校验。
 * @param {{fields: Record<string, unknown>}} parsed 已解析的请求。
 * @returns {{model: string; prompt: string; parameters: VideoParameters} | {error: string; code: string}} 任务参数或固定错误。
 */
function validateRequest({ fields }) {
  const { model, prompt, seconds, size, input_reference: reference } = fields;
  if (typeof model !== "string" || !model.trim() || model.length > 200)
    return { error: "model is required", code: "invalid_request_error" };
  if (typeof prompt !== "string" || !prompt.trim() || [...prompt].length > MAX_PROMPT_CHARACTERS)
    return { error: "prompt must be a non-empty string", code: "invalid_request_error" };

  const hasReference = Object.hasOwn(fields, "input_reference");
  const frame = hasReference ? decodePngDataUrl(reference) : undefined;
  if (
    hasReference &&
    (!frame ||
      frame.length < 33 ||
      !frame.subarray(0, 8).equals(PNG_SIGNATURE) ||
      frame.toString("ascii", 12, 16) !== "IHDR")
  )
    return { error: "input_reference must be a PNG data URL", code: "invalid_request_error" };

  if (typeof seconds !== "string" || !SECONDS_PATTERN.test(seconds))
    return { error: "seconds must be a decimal string", code: "invalid_seconds" };
  const expectedKeys = hasReference ? 5 : 4;
  if (Object.keys(fields).length !== expectedKeys || !SIZES.has(size))
    return { error: "Expected seconds and a supported size only", code: "invalid_request_error" };
  if (frame && frame.readUInt32BE(16) + "x" + frame.readUInt32BE(20) !== size)
    return { error: "input_reference must match size", code: "invalid_request_error" };
  return { model, prompt, parameters: { seconds, size } };
}

/**
 * @param {ServerResponse} response 当前请求的响应。
 * @param {number} status HTTP 状态码。
 * @param {string} code OpenAI 错误码。
 * @param {string} message 错误描述。
 */
function sendError(response, status, code, message) {
  sendJson(response, status, {
    error: { message, type: status === 429 ? "rate_limit_error" : "invalid_request_error", code },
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

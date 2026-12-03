import type { ServerResponse } from "node:http";

/**
 * 输出本地 MP4，支持播放器读取单段 Range 与尾部元数据；越界或多段范围返回 416。
 * @param response - 尚未发送头部的响应。
 * @param data - 已校验的完整项目视频字节。
 * @param range - 可选的 HTTP Range 头，不允许超出实际文件长度。
 */
export function writeVideoContent(
  response: ServerResponse,
  data: Buffer,
  range: string | undefined,
): void {
  const headers = {
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  };
  if (!range) {
    response.writeHead(200, { ...headers, "Content-Length": data.length });
    response.end(data);
    return;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  let start = 0;
  let end = data.length - 1;
  if (match?.[1]) {
    start = Number(match[1]);
    if (match[2]) end = Math.min(Number(match[2]), end);
  } else if (match?.[2]) {
    const suffix = Number(match[2]);
    start = Number.isSafeInteger(suffix) ? Math.max(0, data.length - suffix) : NaN;
  }
  if (
    !match ||
    (!match[1] && !match[2]) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start >= data.length ||
    end < start
  ) {
    response.writeHead(416, {
      ...headers,
      "Content-Range": `bytes */${data.length}`,
      "Content-Length": 0,
    });
    response.end();
    return;
  }
  response.writeHead(206, {
    ...headers,
    "Content-Range": `bytes ${start}-${end}/${data.length}`,
    "Content-Length": end - start + 1,
  });
  response.end(data.subarray(start, end + 1));
}

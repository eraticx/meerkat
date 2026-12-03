import {
  createAssistantMessageEventStream,
  type AssistantMessageEventStream,
  type FetchFunction,
} from "@earendil-works/pi-ai";
import { getErrorReason } from "./error-reason.js";

/**
 * 在 SDK 丢弃底层异常前记录连接原因，并补充到 Pi 的终止错误消息。
 * @param start - 使用被观察的 fetch 启动本次模型请求，取消和重试仍由原适配器处理。
 * @param fetch - 模型原有传输实现；每次成功请求会清除之前重试留下的原因。
 * @returns 转发原有事件的流，为连接失败补充经过脱敏的底层异常信息。
 */
export function streamWithConnectionDiagnostics(
  start: (fetch: FetchFunction) => AssistantMessageEventStream,
  fetch: FetchFunction,
): AssistantMessageEventStream {
  let connectionReason: string | undefined;
  const observedFetch: FetchFunction = async (input, init) => {
    try {
      const response = await fetch(input, init);
      connectionReason = undefined;
      return response;
    } catch (error) {
      connectionReason = getErrorReason(error);
      throw error;
    }
  };
  const source = start(observedFetch);
  const target = createAssistantMessageEventStream();
  void (async () => {
    for await (const event of source) {
      if (event.type === "error" && event.reason === "error") {
        const message = event.error.errorMessage ?? "";
        if (
          connectionReason &&
          (message.startsWith("Connection error.") || message === "Request timed out.")
        ) {
          // Pi 的自动重试依赖原始错误关键词，因此保留 SDK 文本前缀。
          event.error.errorMessage = `${message} ${connectionReason}`;
        }
      }
      target.push(event);
    }
    target.end();
  })();
  return target;
}

import type { SessionHost } from "../session/host/host.js";
import type { SessionRegistry } from "../session/registry.js";
import type { SessionModelRuntime } from "../session/host/model-runtime.js";
import { generateSessionTitle, titleGenerationError } from "../session/host/title-generator.js";

/** 普通会话中的首个已接收图片请求沿用聊天模型辅助命名。 */
export function scheduleImageTitle(
  models: SessionModelRuntime,
  registry: SessionRegistry,
  host: SessionHost,
  message: string,
): void {
  const session = host.describe();
  if (session.name !== null || host.projection.userInputs().count === 0) return;
  if (!session.model) return;
  void generateSessionTitle(models, session.model, message)
    .then((result) => {
      if (registry.peek(session.sessionId) === host)
        host.setTitle(result.title, titleGenerationError(result));
    })
    .catch(() => undefined);
}

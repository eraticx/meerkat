import type { IncomingMessage } from "node:http";
import { listCanvasModelsResponseSchema } from "@meerkat/protocol";

import type { ModelProviderService } from "../model/configure.js";
import { listCanvasModels } from "../video-canvas/models.js";

/** 返回画布操作的只读模型目录。未匹配时返回 null。 */
export function handleCanvasModelRequest(
  providers: ModelProviderService,
  request: IncomingMessage,
  url: URL,
): { status: 200; body: unknown } | null {
  if (request.method !== "GET" || url.pathname !== "/api/video-canvas/models") return null;
  return { status: 200, body: listCanvasModelsResponseSchema.parse(listCanvasModels(providers)) };
}

import { createRegisteredTool, type Tool, type ToolExecutor } from "@meerkat/tool-execution";

const properties = {
  prompt: {
    type: "string",
    minLength: 1,
    maxLength: 100_000,
    description: "实际画面描述或编辑指令，风格和业务描述直接组织进正文。",
  },
  providerId: {
    type: "string",
    pattern: "^[0-9a-f]{32}$",
    description: "已配置的图片提供商；省略时在执行前确认可用默认值。",
  },
  modelId: { type: "string", minLength: 1, description: "已启用且支持本次操作的图片模型。" },
  operation: {
    type: "string",
    enum: ["text-to-image", "image-to-image", "image-edit"],
    description: "明确的创作意图；来源和编辑约束必须保持一致。",
  },
  sourceAttachmentId: {
    type: "string",
    pattern: "^[0-9a-f]{32}$",
    description: "当前会话可访问的来源附件；图生图和编辑必填，文生图不填。",
  },
  aspectRatio: {
    type: ["string", "null"],
    enum: ["1:1", "3:4", "4:3", "16:9", "9:16", "2:3", "3:2", "21:9", null],
  },
  resolution: { type: ["string", "null"], enum: ["1K", "2K", "3K", "4K", null] },
};

/** Serial batch orchestration; count measures provider requests, each of which may return several images. */
export function createImageGenerationTool(
  execute: ToolExecutor,
  prepareArguments: (input: unknown) => unknown,
): Tool {
  return createRegisteredTool({
    name: "generate_images",
    label: "生成图片",
    description:
      "通用图片生成工具，无需图片创作页面。明确 prompt、operation、模型及可访问的来源；count 默认 1，范围 1–4，表示串行生成请求次数，每次实际图片数以结果为准。遵守用户明确的来源、数量及编辑约束；未知付费结果不能自动重试。",
    inputSchema: {
      type: "object",
      properties: {
        ...properties,
        count: {
          type: "integer",
          minimum: 1,
          maximum: 4,
          description: "串行计划生成的请求次数，默认 1。",
        },
      },
      required: ["prompt", "operation"],
      additionalProperties: false,
    },
    prepareArguments,
    executionMode: "sequential",
    permission: { kind: "other" },
    execute,
  });
}

/** One paid provider request, also callable through Pi's normal nested tool pipeline. */
export function createSingleImageGenerationTool(
  execute: ToolExecutor,
  prepareArguments: (input: unknown) => unknown,
): Tool {
  return createRegisteredTool({
    name: "generate_image",
    label: "生成单项图片",
    description:
      "发起一次图片生成请求；供应商可能返回多张图片。参数独立于页面；图生图或编辑必须指定会话可访问的 sourceAttachmentId。结果未知时不得自动重试。",
    inputSchema: {
      type: "object",
      properties,
      required: ["prompt", "operation"],
      additionalProperties: false,
    },
    prepareArguments,
    executionMode: "sequential",
    requiresApproval: true,
    permission: {
      kind: "other",
      check: () => ({ behavior: "ask", reason: "图片生成会向所选提供商发起可能计费的请求。" }),
    },
    execute,
  });
}

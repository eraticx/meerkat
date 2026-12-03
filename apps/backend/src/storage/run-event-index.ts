/** 草稿需要定位的模型边界；每种类型分别按记录 ID 读取索引尾部。 */
export const MODEL_BOUNDARY_EVENT_TYPES = [
  "model.request_started",
  "model.request_finished",
  "model.output_discarded",
] as const;

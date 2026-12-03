import { isAlias, isNode, parseDocument, stringify, visit } from "yaml";
import type { ZodType } from "zod";
import { ApiServiceError } from "../server/errors.js";

/** 读取仅含 JSON 数据的 YAML；重复键、锚点、别名、显式标签及损坏正文均拒绝。 */
export function readCanvasYaml<T>(source: string, schema: ZodType<T>, maxBytes: number): T {
  try {
    if (Buffer.byteLength(source) > maxBytes) throw new Error("budget");
    const document = parseDocument(source, {
      version: "1.2",
      uniqueKeys: true,
      strict: true,
      stringKeys: true,
      prettyErrors: false,
    });
    if (document.errors.length || document.warnings.length) throw new Error("invalid yaml");
    visit(document, (_key, node) => {
      if (isAlias(node) || (isNode(node) && (node.tag || ("anchor" in node && node.anchor))))
        throw new Error("unsupported yaml");
    });
    return schema.parse(document.toJS({ maxAliasCount: 0 }));
  } catch {
    throw new ApiServiceError(
      "STORAGE_CONSISTENCY_ERROR",
      "画布定义或布局已损坏，请保留原数据后修复；不会自动覆盖为空画布。",
    );
  }
}

/** 规范化业务 JSON 为 YAML；只由后端生成，不与外部文件双向编辑。 */
export function writeCanvasYaml(value: unknown): string {
  return stringify(JSON.parse(JSON.stringify(value)) as unknown, {
    version: "1.2",
    aliasDuplicateObjects: false,
  });
}

/** 按 UTF-8 字节执行静态预算，超限时拒绝保存完整记录，禁止截断。 */
export function assertCanvasBudget(value: unknown, maxBytes: number): void {
  if (Buffer.byteLength(JSON.stringify(value)) > maxBytes)
    throw new ApiServiceError(
      "INVALID_REQUEST",
      "画布内容超过保存容量，请减少节点、引用或提示词长度。",
    );
}

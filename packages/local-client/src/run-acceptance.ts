import { runAcceptanceSchema, type RunAcceptance } from "@meerkat/protocol";

/** 校验当前接收回执及其 Session 归属；空回执或无效结构抛出错误。 */
export async function readRunAcceptance(
  response: Response,
  sessionId: string,
): Promise<RunAcceptance> {
  const result = runAcceptanceSchema.parse(await response.json());
  if (result.run && result.run.sessionId !== sessionId)
    throw new Error("Run acceptance belongs to another Session.");
  return result;
}

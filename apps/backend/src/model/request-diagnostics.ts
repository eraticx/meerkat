/** Allowlisted provider metadata; response text, credentials and endpoint URLs are excluded. */
export interface ModelRequestDiagnostics {
  readonly providerStatusCode?: number;
  readonly providerErrorCode?: string;
  readonly providerErrorParameter?: string;
}

/**
 * @param message Transient provider error text formatted by Pi.
 * @returns An HTTP status recognized in the text, or undefined when unavailable.
 */
export function modelRequestHttpStatus(message: string | undefined): number | undefined {
  if (!message) return undefined;
  const statusMatch =
    /\bAPI error \((\d{3})\):/u.exec(message) ??
    /^\s*(\d{3})(?=[\s:])/u.exec(message) ??
    /\[(\d{3})\](?=:)/u.exec(message) ??
    /\bHTTP\s+(\d{3})\b/iu.exec(message) ??
    /\bstatus(?:\s+code)?\s*[:=]?\s*(\d{3})\b/iu.exec(message);
  const status = Number(statusMatch?.[1]);
  return status >= 100 && status <= 599 ? status : undefined;
}

/**
 * Extracts bounded status/code/parameter metadata from Pi's formatted provider errors.
 * @param message Transient error text inspected in memory.
 * @returns Recognized diagnostic fields only.
 */
export function modelRequestDiagnostics(message: string | undefined): ModelRequestDiagnostics {
  if (!message) return {};
  const status = modelRequestHttpStatus(message);
  const bodyIndex = message.indexOf("{");
  let error: Record<string, unknown> | undefined;
  if (bodyIndex >= 0) {
    try {
      const body: unknown = JSON.parse(message.slice(bodyIndex));
      if (body && typeof body === "object" && !Array.isArray(body)) {
        const record = body as Record<string, unknown>;
        const nested = record["error"];
        error =
          nested && typeof nested === "object" && !Array.isArray(nested)
            ? (nested as Record<string, unknown>)
            : record;
      }
    } catch {
      // Pi may retain an unstructured SDK message; do not copy it into diagnostics.
    }
  }
  const code = error?.["code"];
  const parameter = error?.["param"];
  return {
    ...(status !== undefined ? { providerStatusCode: status } : {}),
    ...(typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/u.test(code)
      ? { providerErrorCode: code }
      : {}),
    ...(typeof parameter === "string" && /^[a-zA-Z][a-zA-Z0-9_.[\]]{0,127}$/u.test(parameter)
      ? { providerErrorParameter: parameter }
      : {}),
  };
}

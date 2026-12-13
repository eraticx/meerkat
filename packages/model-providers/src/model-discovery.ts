import type { ListProviderModelsOptions, ProviderAvailableModel } from "./types.js";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_MODEL_COUNT = 5_000;
const MAX_MODEL_ID_LENGTH = 200;

/** Signals that the provider model-list request or response is invalid. */
export class ProviderModelDiscoveryError extends Error {
  public constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ProviderModelDiscoveryError";
  }
}

/**
 * Lists models through an OpenAI-compatible `GET /models` endpoint.
 *
 * @param options - Shared connection values and optional cancellation signal.
 * @returns Unique valid model IDs in provider response order.
 * @throws {ProviderModelDiscoveryError} For transport, HTTP, size or response-shape failures.
 */
export async function listProviderModels(
  options: ListProviderModelsOptions,
): Promise<readonly ProviderAvailableModel[]> {
  if (!options.baseURL) {
    throw new ProviderModelDiscoveryError("Provider model discovery requires a base URL");
  }

  let response: Response;
  try {
    response = await fetch(toModelsEndpoint(options.baseURL), {
      method: "GET",
      headers: {
        accept: "application/json",
        ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
      },
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ProviderModelDiscoveryError("Provider model request failed", { cause: error });
  }

  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderModelDiscoveryError("Provider model endpoint returned an error status");
  }

  return parseModelListResponse(await readLimitedText(response));
}

function toModelsEndpoint(baseURL: string): URL {
  const endpoint = new URL(baseURL);
  const path = endpoint.pathname.replace(/\/+$/, "");
  // Media connections accept full endpoint URLs; discovery uses their API root.
  const root = path.replace(/\/(images\/(generations|edits)|video_generation|videos)$/, "");
  endpoint.pathname = `${root}/models`;
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint;
}

async function readLimitedText(response: Response): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new ProviderModelDiscoveryError("Provider model response is too large");
  }
  if (!response.body) {
    throw new ProviderModelDiscoveryError("Provider model response is empty");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let body = "";
  let received = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      received += chunk.value.byteLength;
      if (received > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new ProviderModelDiscoveryError("Provider model response is too large");
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return body + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

function parseModelListResponse(body: string): readonly ProviderAvailableModel[] {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    throw new ProviderModelDiscoveryError("Provider model response is not valid JSON", {
      cause: error,
    });
  }
  if (!isRecord(value) || !Array.isArray(value["data"])) {
    throw new ProviderModelDiscoveryError("Provider model response does not contain a data array");
  }

  const models: ProviderAvailableModel[] = [];
  const seen = new Set<string>();
  for (const item of value["data"]) {
    if (!isRecord(item) || typeof item["id"] !== "string") continue;
    const id = item["id"].trim();
    if (!id || id.length > MAX_MODEL_ID_LENGTH || seen.has(id)) continue;
    seen.add(id);
    models.push({ id });
    if (models.length === MAX_MODEL_COUNT) break;
  }
  if (value["data"].length > 0 && models.length === 0) {
    throw new ProviderModelDiscoveryError("Provider model response contains no valid model IDs");
  }
  return models;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

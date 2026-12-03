import type { ApiErrorCode } from "@meerkat/protocol";

/** Public-safe failure used by non-Session HTTP resource handlers. */
export class ApiServiceError extends Error {
  public constructor(
    public readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ApiServiceError";
  }
}

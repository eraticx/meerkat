const INSTANCE_BYTE_LIMIT = 64 * 1024 * 1024;
let usedBytes = 0;

/** Reserves the shared durable SSE budget, including queued and transport in-flight frames. */
export function reserveStreamBytes(bytes: number): boolean {
  if (usedBytes + bytes > INSTANCE_BYTE_LIMIT) return false;
  usedBytes += bytes;
  return true;
}

/** Releases only bytes already owned by a connection; accounting errors must not hide a leak. */
export function releaseStreamBytes(bytes: number): void {
  usedBytes -= bytes;
  if (usedBytes < 0) throw new Error("Session stream budget accounting is inconsistent.");
}

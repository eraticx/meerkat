import { configureMeerkatClient, resetMeerkatClient } from "@meerkat/local-client";
import { invoke } from "@tauri-apps/api/core";

interface BackendConnection {
  readonly url: string;
  readonly token: string;
}

const DEVELOPMENT_BACKEND_URL = (
  import.meta.env.VITE_MEERKAT_BACKEND_URL ?? "http://127.0.0.1:16767"
).replace(/\/$/, "");
const DEVELOPMENT_BACKEND_REQUEST_ATTEMPTS = 30;
const DEVELOPMENT_BACKEND_RETRY_DELAY_MS = 100;

let connectionReady = import.meta.env.MODE === "development";
let backendConnectionPromise: Promise<void> | null = null;

if (connectionReady) {
  configureMeerkatClient(
    { url: DEVELOPMENT_BACKEND_URL, token: "" },
    {
      attempts: DEVELOPMENT_BACKEND_REQUEST_ATTEMPTS,
      delayMs: DEVELOPMENT_BACKEND_RETRY_DELAY_MS,
    },
  );
}

/**
 * Initializes the packaged Backend connection before application routes issue API requests.
 *
 * Development mode keeps using the separately managed Backend and resolves immediately.
 *
 * @returns A promise that resolves after a valid loopback URL and session token are available.
 * @throws When the Tauri shell cannot start the Backend or returns invalid connection data.
 */
export function initializeBackendConnection(): Promise<void> {
  if (connectionReady) {
    return Promise.resolve();
  }
  backendConnectionPromise ??= loadBackendConnection("backend_connection");
  return backendConnectionPromise;
}

/**
 * Replaces a failed packaged Backend process and stores its new authenticated connection.
 *
 * @returns A promise that resolves after the replacement Backend reports readiness.
 * @throws When the previous process cannot stop or the replacement Backend cannot start.
 */
export function restartBackendConnection(): Promise<void> {
  connectionReady = false;
  resetMeerkatClient();
  backendConnectionPromise = loadBackendConnection("restart_backend");
  return backendConnectionPromise;
}

function loadBackendConnection(command: "backend_connection" | "restart_backend"): Promise<void> {
  return invoke<BackendConnection>(command)
    .then((connection) => {
      configureMeerkatClient(validateBackendConnection(connection));
      connectionReady = true;
    })
    .catch((error: unknown) => {
      backendConnectionPromise = null;
      throw error;
    });
}

function validateBackendConnection(connection: BackendConnection): BackendConnection {
  const url = new URL(connection.url);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    connection.token.length < 32
  ) {
    throw new Error("Tauri returned an invalid Backend connection.");
  }
  return { url: connection.url.replace(/\/$/, ""), token: connection.token };
}

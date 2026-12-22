import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

import { MeerkatApiError } from "@meerkat/local-client";
import type { McpOAuthMode } from "@meerkat/protocol";

import { cancelMcpOAuthAttempt, getMcpOAuthAttempt, startMcpOAuth } from "@/lib/api/mcp-servers";
import { t } from "@/lib/i18n";

const POLL_DELAY_MS = 750;

type Progress = {
  readonly serverId: string;
  readonly state: "starting" | "waiting" | "saving";
};

interface ActiveAttempt {
  readonly serverId: string;
  readonly controller: AbortController;
  attemptId?: string;
}

/** Opens the system browser on an explicit click and polls only the local, non-sensitive status. */
export function useMcpOAuth(options: {
  readonly onAuthorized: (serverId: string) => Promise<void>;
  readonly refresh: (signal: AbortSignal) => Promise<void>;
  readonly onError: (message: string | null) => void;
}) {
  const current = useRef<ActiveAttempt | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);

  useEffect(
    () => () => {
      const attempt = current.current;
      current.current = null;
      // Only stop observing here. The Backend owns the lifetime of the browser flow and its grant.
      attempt?.controller.abort();
    },
    [],
  );

  const start = async (serverId: string, mode: McpOAuthMode): Promise<void> => {
    if (current.current) return;
    const attempt: ActiveAttempt = { serverId, controller: new AbortController() };
    current.current = attempt;
    const { signal } = attempt.controller;
    setProgress({ serverId, state: "starting" });
    options.onError(null);
    let authorized = false;
    try {
      const response = await startMcpOAuth(serverId, mode, signal);
      if (signal.aborted) return;
      attempt.attemptId = response.attemptId;
      if (response.authorizationUrl) {
        try {
          await invoke("open_external_url", { url: response.authorizationUrl });
        } catch {
          await cancelMcpOAuthAttempt(serverId, response.attemptId).catch(() => undefined);
          if (!signal.aborted) options.onError(t("无法打开系统浏览器，请重试授权。"));
          return;
        }
      }
      while (!signal.aborted) {
        const result = await getMcpOAuthAttempt(serverId, response.attemptId, signal);
        if (signal.aborted) break;
        if (result.state === "waiting" || result.state === "saving") {
          setProgress({ serverId, state: result.state });
          await waitForPoll(signal);
          continue;
        }
        if (result.state === "authorized") authorized = true;
        else if (result.state === "expired") options.onError(t("OAuth 授权已超时，请重试。"));
        else if (result.state === "failed") options.onError(t(result.message));
        break;
      }
    } catch (error) {
      if (!signal.aborted) options.onError(oauthError(error));
    } finally {
      if (!signal.aborted) {
        // Retest after the credential outcome, not merely after the browser opens or redirects.
        if (authorized) await options.onAuthorized(serverId);
        else await options.refresh(signal).catch(() => undefined);
      }
      if (current.current === attempt) {
        current.current = null;
        setProgress(null);
      }
    }
  };

  const cancel = async (): Promise<void> => {
    const attempt = current.current;
    if (!attempt?.attemptId) return;
    try {
      await cancelMcpOAuthAttempt(attempt.serverId, attempt.attemptId);
    } catch (error) {
      if (current.current === attempt) options.onError(oauthError(error));
    }
  };

  return { progress, start, cancel };
}

function waitForPoll(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = window.setTimeout(finish, POLL_DELAY_MS);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function oauthError(error: unknown): string {
  return error instanceof MeerkatApiError ? t(error.message) : t("MCP OAuth 授权未完成，请重试。");
}

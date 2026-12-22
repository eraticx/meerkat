/** Labels and public-safe errors shown by MCP OAuth settings. */
export const mcpOAuthMessages = {
  授权: { en: "Authorize", "zh-CN": "授权" },
  重新授权: { en: "Authorize again", "zh-CN": "重新授权" },
  取消授权: { en: "Cancel authorization", "zh-CN": "取消授权" },
  等待浏览器授权: { en: "Waiting for authorization in browser", "zh-CN": "等待浏览器授权" },
  "正在准备 OAuth 授权": { en: "Preparing OAuth authorization", "zh-CN": "正在准备 OAuth 授权" },
  "正在保存 OAuth 授权": { en: "Saving OAuth authorization", "zh-CN": "正在保存 OAuth 授权" },
  "OAuth 已授权": { en: "OAuth authorized", "zh-CN": "OAuth 已授权" },
  "OAuth 已授权（仅本次运行）": {
    en: "OAuth authorized for this run only",
    "zh-CN": "OAuth 已授权（仅本次运行）",
  },
  仅本次运行授权: { en: "Authorize for this run only", "zh-CN": "仅本次运行授权" },
  改为持久授权: { en: "Save authorization for future runs", "zh-CN": "改为持久授权" },
  "凭证库不可用，请恢复访问后重试。": {
    en: "Credential storage is unavailable. Restore access and try again.",
    "zh-CN": "凭证库不可用，请恢复访问后重试。",
  },
  "同时清除 Meerkat 管理的本机 OAuth 凭证，不会撤销服务端授权。": {
    en: "This also clears Meerkat-managed local OAuth credentials without revoking the remote grant.",
    "zh-CN": "同时清除 Meerkat 管理的本机 OAuth 凭证，不会撤销服务端授权。",
  },
  "之前在 Meerkat 会话通过 Pi 保存的旧授权不受影响。": {
    en: "Earlier authorizations saved through Pi in a Meerkat session are not affected.",
    "zh-CN": "之前在 Meerkat 会话通过 Pi 保存的旧授权不受影响。",
  },
  "此服务不支持 Meerkat 的动态客户端注册或 PKCE。": {
    en: "This server does not support Meerkat's dynamic client registration or PKCE.",
    "zh-CN": "此服务不支持 Meerkat 的动态客户端注册或 PKCE。",
  },
  "无法打开系统浏览器，请重试授权。": {
    en: "Could not open the system browser. Try authorizing again.",
    "zh-CN": "无法打开系统浏览器，请重试授权。",
  },
  "OAuth 授权已超时，请重试。": {
    en: "OAuth authorization timed out. Try again.",
    "zh-CN": "OAuth 授权已超时，请重试。",
  },
  "MCP OAuth 授权未完成，请重试。": {
    en: "MCP OAuth authorization did not complete. Try again.",
    "zh-CN": "MCP OAuth 授权未完成，请重试。",
  },
  "MCP 系统凭证库不可用，请恢复访问后重试。": {
    en: "System credential storage is unavailable for MCP. Restore access and try again.",
    "zh-CN": "MCP 系统凭证库不可用，请恢复访问后重试。",
  },
} as const;

import { createRegisteredTool, textToolResult, type AgentTool } from "@meerkat/tool-execution";

import { objectSchema } from "./tool-input.js";

/**
 * Creates a read-only source for volatile local runtime facts that models must not infer.
 *
 * @returns A permission-free tool that observes local time, timezone, locale and platform on call.
 */
export function createEnvironmentTool(): AgentTool {
  return createRegisteredTool({
    name: "environment",
    description:
      "读取当前 Meerkat 运行环境中会随机器或时间变化的只读事实，包括本地日期时间、UTC 时间、时区、区域设置、操作系统和架构。仅在回答依赖这些事实时调用，不要根据模型知识猜测。",
    inputSchema: objectSchema({}, []),
    permission: { kind: "read" },
    execute: () => {
      const observedAt = new Date();
      const locale = Intl.DateTimeFormat().resolvedOptions();
      const details = {
        localDateTime: formatLocalDateTime(observedAt),
        utcDateTime: observedAt.toISOString(),
        timeZone: locale.timeZone,
        locale: locale.locale,
        platform: process.platform,
        architecture: process.arch,
      };
      return textToolResult(
        [
          `本地时间：${details.localDateTime}`,
          `UTC 时间：${details.utcDateTime}`,
          `时区：${details.timeZone}`,
          `区域设置：${details.locale}`,
          `操作系统：${details.platform}`,
          `架构：${details.architecture}`,
        ].join("\n"),
        details,
      );
    },
  });
}

function formatLocalDateTime(value: Date): string {
  const offsetMinutes = -value.getTimezoneOffset();
  const offsetSign = offsetMinutes >= 0 ? "+" : "-";
  const absoluteOffset = Math.abs(offsetMinutes);
  const offsetHours = Math.floor(absoluteOffset / 60);
  const offsetRemainder = absoluteOffset % 60;
  return [
    `${String(value.getFullYear())}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`,
    `T${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`,
    `${offsetSign}${pad(offsetHours)}:${pad(offsetRemainder)}`,
  ].join("");
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

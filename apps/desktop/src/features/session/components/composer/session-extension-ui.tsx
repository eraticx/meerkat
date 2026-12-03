import { useEffect, useState } from "react";
import type { SessionUiRequest } from "@meerkat/protocol";
import { Button } from "@/components/ui/button";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";

type SessionDialogRequest = Extract<
  SessionUiRequest,
  { method: "select" | "confirm" | "input" | "editor" }
>;

/** 展示 Pi 扩展的输入框旁信息块，保持扩展原始行内容。 */
export function ExtensionWidgets({
  widgets,
}: {
  readonly widgets: readonly { readonly lines: readonly string[] }[];
}) {
  if (widgets.length === 0) return null;
  return (
    <div className="my-2 space-y-1 border-l-2 pl-2 text-xs text-muted-foreground">
      {widgets.flatMap(({ lines }, widgetIndex) =>
        lines.map((line, lineIndex) => <div key={`${widgetIndex}:${lineIndex}`}>{line}</div>),
      )}
    </div>
  );
}

/** 展示审批及扩展输入；工作区按请求类型选择持久审批或普通问答接口。 */
export function ExtensionDialog({
  request,
  workspace,
}: {
  readonly request: SessionDialogRequest;
  readonly workspace: SessionWorkspace;
}) {
  const [value, setValue] = useState(() => dialogInitialValue(request));
  const disabled = workspace.isRespondingUi || !workspace.view?.isConnected;
  useEffect(() => setValue(dialogInitialValue(request)), [request]);
  return (
    <div className="mx-auto mb-3 max-w-3xl rounded-md border bg-muted/20 p-3 text-sm">
      <div className="font-medium">{request.title}</div>
      {request.method === "confirm" ? (
        <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-muted-foreground select-text">
          {request.message}
        </p>
      ) : request.method === "select" ? (
        <select
          className="mt-3 h-8 w-full rounded-md border bg-background px-2 text-xs outline-none focus-visible:border-ring"
          value={value}
          disabled={disabled}
          onChange={(event) => setValue(event.target.value)}
        >
          {request.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <textarea
          rows={request.method === "editor" ? 5 : 2}
          value={value}
          disabled={disabled}
          placeholder={request.method === "input" ? request.placeholder : undefined}
          className="mt-3 w-full resize-y rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring"
          onChange={(event) => setValue(event.target.value)}
        />
      )}
      <div className="mt-3 flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => void workspace.respondUi(request.id, { cancelled: true })}
        >
          取消
        </Button>
        <Button
          size="sm"
          disabled={disabled}
          onClick={() =>
            void workspace.respondUi(
              request.id,
              request.method === "confirm" ? { confirmed: true } : { value },
            )
          }
        >
          确认
        </Button>
      </div>
    </div>
  );
}

/** 判断需要用户响应的扩展请求，通知和状态更新不打开弹窗。 */
export function isDialogRequest(request: SessionUiRequest): request is SessionDialogRequest {
  return ["select", "confirm", "input", "editor"].includes(request.method);
}

function dialogInitialValue(request: SessionDialogRequest): string {
  if (request.method === "select") return request.options[0] ?? "";
  if (request.method === "editor") return request.prefill ?? "";
  return "";
}

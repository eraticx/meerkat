import { Channel, invoke } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

import { t } from "@/lib/i18n";
import { type ResolvedTheme, useThemeStore } from "@/lib/theme";

const INPUT_CHUNK = 16 * 1024;
const MAX_PENDING_INPUT = 1024 * 1024;
const mac = navigator.userAgent.includes("Macintosh");

const TERMINAL_THEMES: Readonly<Record<ResolvedTheme, ITheme>> = {
  light: {
    background: "#f6f5f3",
    foreground: "#23211f",
    cursor: "#23211f",
    cursorAccent: "#f6f5f3",
    selectionBackground: "#e4d8c8",
    black: "#2b2927",
    red: "#c23b2b",
    green: "#2f7a4d",
    yellow: "#a36312",
    blue: "#2864a8",
    magenta: "#8a428f",
    cyan: "#1e7682",
    white: "#e7e4df",
    brightBlack: "#6e6a65",
    brightRed: "#d64c3b",
    brightGreen: "#3c8f5d",
    brightYellow: "#ba7318",
    brightBlue: "#3676bf",
    brightMagenta: "#a052a6",
    brightCyan: "#278b99",
    brightWhite: "#fcfbfa",
  },
  dark: {
    background: "#161514",
    foreground: "#ebe8e4",
    cursor: "#e39b4f",
    cursorAccent: "#161514",
    selectionBackground: "#3d352c",
    black: "#252422",
    red: "#e06c60",
    green: "#67b882",
    yellow: "#e0a958",
    blue: "#6fa6e6",
    magenta: "#c287cf",
    cyan: "#5bb5c2",
    white: "#dcd8d2",
    brightBlack: "#7b7772",
    brightRed: "#eb8378",
    brightGreen: "#7ec996",
    brightYellow: "#ebc074",
    brightBlue: "#8bb9ed",
    brightMagenta: "#d2a0dd",
    brightCyan: "#76c7d3",
    brightWhite: "#f7f5f2",
  },
};

type Frame = ArrayBuffer | { ready: string } | { exitCode: number } | { error: string };

/** 仅小粒度的状态变化交给 React。数据帧直接交给 xterm 解码。 */
export interface TerminalUpdate {
  readonly status?: "running" | "failed" | "exited";
  readonly exitCode?: number;
  readonly message?: string | null;
}

function startError(error: unknown): string {
  if (error === "limit") return "最多同时运行 32 个终端，请先结束其他终端。";
  if (error === "directory") return "启动目录不可用，请重新选择项目或工作树。";
  return "无法启动本地终端，请检查目录和系统 Shell。";
}

/**
 * 用户明确新建时创建一个 PTY 和一个长期持有的模拟器。目录已经项目上下文校验。
 * 返回面板可用的操作和关闭方法。IPC 错误仅通过固定提示上报，避免输出或路径进入诊断信息。
 */
export function createTerminal(directory: string, update: (change: TerminalUpdate) => void) {
  const terminal = new Terminal({
    cursorBlink: true,
    logLevel: "off",
    disableStdin: true,
    fontFamily:
      'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: 13,
    lineHeight: 1.24,
    scrollback: 5000,
    theme: TERMINAL_THEMES[useThemeStore.getState().resolvedTheme],
    linkHandler: { activate: () => undefined },
  });
  const unsubscribeTheme = useThemeStore.subscribe((state, previous) => {
    if (state.resolvedTheme !== previous.resolvedTheme) {
      terminal.options.theme = TERMINAL_THEMES[state.resolvedTheme];
    }
  });
  // 消费应用发出的剪贴板操作，不为转义序列提供系统剪贴板或链接访问。
  terminal.parser.registerOscHandler(52, () => true);
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  const surface = document.createElement("div");
  surface.className = "h-full w-full";
  surface.setAttribute("data-locale-skip", "");
  const encoder = new TextEncoder();
  let id: string | null = null;
  let ended = false;
  let closing = false;
  let closeRequest: Promise<void> | undefined;
  let pendingBytes = 0;
  let parsedBytes = 0;
  let parsedPackets = 0;
  let writes = Promise.resolve();
  let attachment = 0;

  const notifyIoError = () => {
    if (!ended && !closing) update({ message: "终端通信失败，请关闭后重新打开。" });
  };

  // 等待上一轮 resize 完成再提交新尺寸，拖动过程中只保留最后一组行列数。
  let resizing = false;
  const resize = async () => {
    if (!id || ended || closing || resizing) return;
    const { cols, rows } = terminal;
    resizing = true;
    try {
      await invoke("terminal_resize", { id, cols, rows });
    } catch {
      notifyIoError();
    } finally {
      resizing = false;
      if (cols !== terminal.cols || rows !== terminal.rows) void resize();
    }
  };
  terminal.onResize(() => void resize());

  const channel = new Channel<Frame>();
  channel.onmessage = (frame) => {
    if (ended || closing) return;
    if (frame instanceof ArrayBuffer) {
      const length = frame.byteLength;
      terminal.write(new Uint8Array(frame), () => {
        if (ended || closing) return;
        parsedBytes += length;
        parsedPackets += 1;
        if (parsedBytes < 32 * 1024 && parsedPackets < 32) return;
        void invoke("terminal_ack", { id, bytes: parsedBytes, packets: parsedPackets }).catch(
          notifyIoError,
        );
        parsedBytes = 0;
        parsedPackets = 0;
      });
    } else if ("ready" in frame) {
      id = frame.ready;
      terminal.options.disableStdin = false;
      update({ status: "running" });
      void resize();
    } else {
      ended = true;
      terminal.options.disableStdin = true;
      // 退出消息与原始字节同属一个 Channel，等最后一批字节解析完再展示退出码。
      terminal.write("", () => {
        if (closing) return;
        if ("exitCode" in frame)
          update({ status: "exited", exitCode: frame.exitCode, message: null });
        else update({ status: "failed", message: startError(frame.error) });
      });
    }
  };
  const created = invoke<string>("terminal_create", {
    directory,
    cols: terminal.cols,
    rows: terminal.rows,
    output: channel,
  }).catch((error: unknown) => {
    ended = true;
    if (!closing) update({ status: "failed", message: startError(error) });
    return null;
  });

  // 一次只传一块。按键、二进制鼠标协议和粘贴共用同一条队列。
  const send = (data: Uint8Array) => {
    if (!id || closing || ended) return;
    if (pendingBytes + data.byteLength > MAX_PENDING_INPUT) {
      update({ message: "终端输入过长或积压，请稍后分段输入。" });
      return;
    }
    pendingBytes += data.byteLength;
    writes = writes
      .then(async () => {
        for (
          let offset = 0;
          offset < data.byteLength && !closing && !ended;
          offset += INPUT_CHUNK
        ) {
          await invoke("terminal_write", {
            id,
            data: Array.from(data.subarray(offset, offset + INPUT_CHUNK)),
          });
        }
      })
      .catch(notifyIoError)
      .finally(() => {
        pendingBytes -= data.byteLength;
      });
  };
  terminal.onData((text) => send(encoder.encode(text)));
  terminal.onBinary((bytes) => send(Uint8Array.from(bytes, (byte) => byte.charCodeAt(0))));

  const clipboardError = () => update({ message: "无法访问剪贴板，请使用系统复制或粘贴快捷键。" });
  const copy = async () => {
    const selection = terminal.getSelection();
    if (!selection) return;
    try {
      await navigator.clipboard.writeText(selection);
    } catch {
      clipboardError();
    }
  };
  const paste = async (provided?: string) => {
    if (!id || ended || closing) return;
    const owner = attachment;
    try {
      const text = provided ?? (await navigator.clipboard.readText());
      if (!text || owner !== attachment) return;
      if (
        /[\r\n]/u.test(text) &&
        !(await confirm(t("粘贴的内容含有换行，可能立即执行命令。继续粘贴吗？"), {
          kind: "warning",
          title: t("终端"),
          okLabel: t("粘贴"),
          cancelLabel: t("取消"),
        }))
      )
        return;
      if (owner === attachment && surface.isConnected && !ended && !closing) {
        terminal.focus();
        terminal.paste(text);
      }
    } catch {
      clipboardError();
    }
  };
  surface.addEventListener(
    "paste",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      void paste(event.clipboardData?.getData("text/plain") ?? "");
    },
    true,
  );
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.altKey || event.isComposing) return true;
    const key = event.key.toLowerCase();
    if (mac && event.metaKey && (key === "c" || key === "v")) return false;
    if (!mac && event.ctrlKey && key === "v" && !event.shiftKey) return false;
    if (!mac && event.ctrlKey && event.shiftKey && (key === "c" || key === "v")) {
      event.preventDefault();
      if (event.type === "keydown") void (key === "c" ? copy() : paste());
      return false;
    }
    return true;
  });

  /** 仅在可见面板挂载一次 xterm DOM。卸载时保留解析器和回滚区，停止测量并释放焦点。 */
  const attach = (host: HTMLDivElement) => {
    host.append(surface);
    if (!terminal.element) terminal.open(surface);
    const measure = () => {
      if (surface.clientWidth && surface.clientHeight) fit.fit();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(surface);
    measure();
    const focus = requestAnimationFrame(() => terminal.focus());
    return () => {
      attachment += 1;
      cancelAnimationFrame(focus);
      observer.disconnect();
      terminal.blur();
      surface.remove();
    };
  };

  /** 在主机确认释放资源后丢弃模拟器，超时则保留标签供重试。 */
  const release = async () => {
    closing = true;
    try {
      const key = await created;
      if (key && !ended) await invoke("terminal_close", { id: key });
      unsubscribeTheme();
      terminal.dispose();
      surface.remove();
    } catch {
      closing = false;
      closeRequest = undefined;
      throw new Error(t("无法结束终端，请重试。"));
    }
  };
  return {
    attach,
    close: () => (closeRequest ??= release()),
    focus: () => terminal.focus(),
    copy,
    paste: () => paste(),
    clear: () => {
      terminal.clear();
      terminal.focus();
    },
  };
}

export type TerminalSession = ReturnType<typeof createTerminal>;

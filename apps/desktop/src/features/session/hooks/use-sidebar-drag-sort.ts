import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

interface SidebarDragOptions {
  readonly disabled: boolean;
  readonly searching: boolean;
  /** 成员、归属、可见性及展开状态的签名；内容更新不改变签名。 */
  readonly structureKey: string;
  readonly onReorderProjects: (ids: readonly string[]) => void;
  readonly onReorderSessions: (projectId: string | null, ids: readonly string[]) => void;
}

/** 拖动预览和插入线使用视口坐标，可在 body 上渲染。 */
export interface SidebarDragPreview {
  readonly id: string;
  readonly kind: "project" | "session";
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly indicator: {
    readonly top: number;
    readonly left: number;
    readonly width: number;
  } | null;
}

interface DragSession {
  id: string;
  kind: "project" | "session";
  group: string;
  pinned: boolean;
  projectId: string | null;
  label: string;
  ids: string[];
  structureKey: string;
  pointerId: number;
  handle: HTMLElement;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  targetIds: string[] | null;
}

/**
 * 协调名称区域的鼠标拖拽：5px 阈值、同组且置顶状态相同的落点、边缘滚动及取消清理。
 * @param options - 可用状态、列表结构签名和可见顺序回调。
 * @returns 滚动容器 ref、委托事件和视口坐标预览；有效松开才提交排序。
 */
export function useSidebarDragSort(options: SidebarDragOptions) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const sessionRef = useRef<DragSession | null>(null);
  const suppressedClick = useRef(false);
  const cancelRef = useRef<() => void>(() => undefined);
  const [preview, setPreview] = useState<SidebarDragPreview | null>(null);

  useEffect(() => {
    let frame = 0;

    const finish = (publish = true) => {
      const session = sessionRef.current;
      sessionRef.current = null;
      cancelAnimationFrame(frame);
      frame = 0;
      if (session?.handle.hasPointerCapture(session.pointerId)) {
        session.handle.releasePointerCapture(session.pointerId);
      }
      if (publish) setPreview(null);
    };
    cancelRef.current = () => finish();

    const measure = (session: DragSession) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      const bounds = viewport.getBoundingClientRect();
      const rows = sortableRows(viewport, session.kind, session.group, session.pinned);
      session.targetIds = null;
      let indicator: SidebarDragPreview["indicator"] = null;
      if (
        session.x >= bounds.left &&
        session.x <= bounds.right &&
        session.y >= bounds.top &&
        session.y <= bounds.bottom &&
        rows.map((row) => row.dataset["sidebarSortId"]).join("\n") === session.ids.join("\n")
      ) {
        const rectangles = rows.map((row) => ({ row, rect: row.getBoundingClientRect() }));
        const first = rectangles[0];
        const last = rectangles.at(-1);
        if (first && last && session.y >= first.rect.top - 8 && session.y <= last.rect.bottom + 8) {
          const distance = (rect: DOMRect) =>
            Math.max(rect.top - session.y, session.y - rect.bottom, 0);
          const target = rectangles.reduce((nearest, item) =>
            distance(item.rect) < distance(nearest.rect) ? item : nearest,
          );
          const targetId = target.row.dataset["sidebarSortId"];
          if (targetId && targetId !== session.id) {
            const after = session.y >= (target.rect.top + target.rect.bottom) / 2;
            const ids = session.ids.filter((id) => id !== session.id);
            ids.splice(ids.indexOf(targetId) + (after ? 1 : 0), 0, session.id);
            session.targetIds = ids;
            const top = after ? target.rect.bottom : target.rect.top;
            if (top >= bounds.top && top <= bounds.bottom) {
              indicator = { top, left: bounds.left + 8, width: bounds.width - 16 };
            }
          }
        }
      }
      setPreview({
        id: session.id,
        kind: session.kind,
        label: session.label,
        x: session.x,
        y: session.y,
        indicator,
      });
    };

    const tick = () => {
      frame = 0;
      const session = sessionRef.current;
      const viewport = viewportRef.current;
      if (!session?.active || !viewport) return;
      const bounds = viewport.getBoundingClientRect();
      const previousTop = viewport.scrollTop;
      if (
        session.x >= bounds.left &&
        session.x <= bounds.right &&
        session.y >= bounds.top &&
        session.y <= bounds.bottom
      ) {
        const edge = 36;
        const delta =
          session.y < bounds.top + edge
            ? -12 * (1 - (session.y - bounds.top) / edge)
            : session.y > bounds.bottom - edge
              ? 12 * (1 - (bounds.bottom - session.y) / edge)
              : 0;
        viewport.scrollTop += delta;
      }
      measure(session);
      if (viewport.scrollTop !== previousTop) frame = requestAnimationFrame(tick);
    };

    const move = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      session.x = event.clientX;
      session.y = event.clientY;
      if (
        !session.active &&
        Math.hypot(session.x - session.startX, session.y - session.startY) >= 5
      ) {
        session.active = true;
        suppressedClick.current = true;
        session.handle.setPointerCapture(session.pointerId);
      }
      if (session.active) {
        event.preventDefault();
        if (!frame) frame = requestAnimationFrame(tick);
      }
    };
    const up = (event: PointerEvent) => {
      const session = sessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      if (session.active) {
        session.x = event.clientX;
        session.y = event.clientY;
        measure(session);
      }
      finish();
      const latest = optionsRef.current;
      if (
        !session.active ||
        !session.targetIds ||
        latest.disabled ||
        latest.structureKey !== session.structureKey
      )
        return;
      if (session.ids.every((id, index) => id === session.targetIds?.[index])) return;
      if (session.kind === "project") latest.onReorderProjects(session.targetIds);
      else if (!latest.searching) latest.onReorderSessions(session.projectId, session.targetIds);
    };
    const cancel = (event: PointerEvent) => {
      if (event.pointerId === sessionRef.current?.pointerId) finish();
    };
    const blur = () => finish();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && sessionRef.current) {
        event.preventDefault();
        finish();
      }
    };
    const scroll = () => {
      if (sessionRef.current?.active && !frame) frame = requestAnimationFrame(tick);
    };
    const viewport = viewportRef.current;
    document.addEventListener("pointermove", move, { passive: false });
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", cancel);
    document.addEventListener("lostpointercapture", cancel);
    document.addEventListener("keydown", keydown);
    window.addEventListener("blur", blur);
    viewport?.addEventListener("scroll", scroll);
    return () => {
      finish(false);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", cancel);
      document.removeEventListener("lostpointercapture", cancel);
      document.removeEventListener("keydown", keydown);
      window.removeEventListener("blur", blur);
      viewport?.removeEventListener("scroll", scroll);
    };
  }, []);

  useEffect(() => {
    const session = sessionRef.current;
    if (
      session &&
      (options.disabled ||
        options.structureKey !== session.structureKey ||
        (session.kind === "session" && options.searching))
    ) {
      cancelRef.current();
    }
  }, [options.disabled, options.searching, options.structureKey]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    suppressedClick.current = false;
    cancelRef.current();
    if (event.button !== 0 || event.pointerType !== "mouse" || optionsRef.current.disabled) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const handle = target.closest<HTMLElement>("[data-sidebar-drag-handle]");
    const row = handle?.closest<HTMLElement>("[data-sidebar-sort-id]");
    const viewport = viewportRef.current;
    const id = row?.dataset["sidebarSortId"];
    const kind = row?.dataset["sidebarSortKind"];
    const group = row?.dataset["sidebarSortGroup"];
    const pinned = row?.dataset["sidebarSortPinned"] === "true";
    if (
      !handle ||
      !row ||
      !viewport?.contains(row) ||
      !id ||
      !group ||
      (kind !== "project" && kind !== "session")
    )
      return;
    if (kind === "session" && optionsRef.current.searching) return;
    const ids = sortableRows(viewport, kind, group, pinned).flatMap((item) =>
      item.dataset["sidebarSortId"] ? [item.dataset["sidebarSortId"]] : [],
    );
    if (ids.length < 2) return;
    sessionRef.current = {
      id,
      kind,
      group,
      pinned,
      projectId: group === "standalone" ? null : group,
      label: handle.textContent?.trim() ?? "",
      ids,
      structureKey: optionsRef.current.structureKey,
      pointerId: event.pointerId,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      targetIds: null,
    };
  };

  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressedClick.current || event.detail === 0) return;
    suppressedClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return { viewportRef, onPointerDown, onClickCapture, preview };
}

/** 只读取同种类、分组及置顶状态的可见行，避免跨置顶边界拖动。 */
function sortableRows(
  viewport: HTMLElement,
  kind: "project" | "session",
  group: string,
  pinned: boolean,
): HTMLElement[] {
  return [...viewport.querySelectorAll<HTMLElement>(`[data-sidebar-sort-kind="${kind}"]`)].filter(
    (row) =>
      row.dataset["sidebarSortGroup"] === group &&
      row.dataset["sidebarSortPinned"] === String(pinned),
  );
}

import {
  SCROLL_EPSILON,
  computeSpacerHeight,
  getContentItems,
  getMaxScrollTop,
  parsePixels,
} from "./message-scroller-geometry";

/** 可跨条目重挂载恢复的阅读位置；索引用于识别没有显式版本的前插。 */
interface ReadingAnchor {
  readonly id: string;
  readonly element: HTMLElement;
  readonly index: number;
  readonly viewportTop: number;
}

interface ReadingPositionSource {
  getContent: () => HTMLDivElement | null;
  getViewport: () => HTMLDivElement | null;
  getMessage: (id: string) => HTMLElement | undefined;
}

/** 管理独立于消息高度的尾部留白；用于回合定位与短内容保位。 */
class MessageScrollerSpacer {
  public element: HTMLDivElement | null = null;
  public height = 0;
  private gap = 0;

  /** 绑定占位节点，卸载时丢弃其尺寸状态。 */
  public readonly attach = (element: HTMLDivElement | null): void => {
    this.element = element;
    this.height = 0;
    const style = element?.parentElement ? window.getComputedStyle(element.parentElement) : null;
    this.gap = style ? parsePixels(style.rowGap === "normal" ? style.gap : style.rowGap) : 0;
  };

  /** 高度舍入为非负像素；激活时抵消 flex 行间距，以实际占位高度计入滚动范围。 */
  public readonly resize = (height: number): void => {
    if (!this.element) return;
    const clamped = Math.max(0, Math.ceil(height));
    if (this.height === clamped) return;
    this.height = clamped;
    this.element.hidden = clamped === 0;
    this.element.style.height = `${clamped}px`;
    this.element.style.marginTop = clamped > 0 ? `${-this.gap}px` : "";
  };
}

/**
 * 维护对话阅读锚点与底部留白：负责捕获多备选可见条目、在历史前插或占位转实测高度时恢复偏移，
 * 以及在用户离开底部或内容增高后自动回收不再需要的底部留白。
 */
export class MessageReadingPosition {
  private readonly spacer = new MessageScrollerSpacer();
  private anchors: ReadingAnchor[] = [];

  public constructor(private readonly source: ReadingPositionSource) {}

  public get spacerElement(): HTMLDivElement | null {
    return this.spacer.element;
  }

  public get spacerHeight(): number {
    return this.spacer.height;
  }

  /** 绑定底部占位节点。 */
  public readonly attachSpacer = (element: HTMLDivElement | null): void => {
    this.spacer.attach(element);
  };

  /** 调整底部占位高度（像素），用于回合置顶或短内容保位。 */
  public readonly resizeSpacer = (height: number): void => {
    this.spacer.resize(height);
  };

  public hasAnchors(): boolean {
    return this.anchors.length > 0;
  }

  public clear(): void {
    this.anchors = [];
  }

  /**
   * 记录首个可见消息及紧随的备选条目（最多 3 个），页首工具分组合并时仍有可恢复的偏移。
   *
   * @param preferred - 优先保位的条目或其内部元素。
   * @param keepVisible - 收起条目时将目标视口偏移钳制在顶部以内，保留预览入口。
   */
  public capture(preferred?: HTMLElement, keepVisible = false): void {
    const content = this.source.getContent();
    const viewport = this.source.getViewport();
    if (!content || !viewport) {
      this.anchors = [];
      return;
    }
    const items = getContentItems(content, this.spacer.element);
    const bounds = viewport.getBoundingClientRect();
    const next: ReadingAnchor[] = [];
    const row = preferred?.closest<HTMLElement>("[data-message-id]");
    const preferredId = row?.dataset["messageId"];
    if (row?.parentElement === content && preferredId) {
      const offset = row.getBoundingClientRect().top - bounds.top;
      next.push({
        id: preferredId,
        element: row,
        index: items.indexOf(row),
        viewportTop: keepVisible ? Math.max(0, offset) : offset,
      });
    }
    for (const [index, item] of items.entries()) {
      const id = item.dataset["messageId"];
      if (!id || item === row) continue;
      const rect = item.getBoundingClientRect();
      if (rect.height <= 0 || rect.bottom <= bounds.top) continue;
      if (!next.length && rect.top >= bounds.bottom) break;
      next.push({ id, element: item, index, viewportTop: rect.top - bounds.top });
      if (next.length === 3) break;
    }
    this.anchors = next;
  }

  /** 识别没有显式分页信号的 DOM 前插；原首行被合并时以第一个仍在列表中的锚点为准。 */
  public didPrepend(items: readonly HTMLElement[], previousFirst: HTMLElement | null): boolean {
    const previousFirstIndex = previousFirst ? items.indexOf(previousFirst) : -1;
    if (previousFirstIndex >= 0) return previousFirstIndex > 0;
    for (const { element, index } of this.anchors) {
      const nextIndex = items.indexOf(element);
      if (nextIndex >= 0) return nextIndex > index;
    }
    return false;
  }

  /** 仅保留支撑当前滚动位置所必需的尾部留白；向上滚动离开底部或内容增长后自动回收。 */
  public trimSpacer(): void {
    const content = this.source.getContent();
    const viewport = this.source.getViewport();
    if (!content || !viewport || this.spacer.height === 0) return;
    const required = Math.max(
      0,
      computeSpacerHeight({
        content,
        scrollTop: viewport.scrollTop,
        spacer: this.spacer.element,
        viewport,
      }),
    );
    if (required < this.spacer.height) this.spacer.resize(required);
  }

  /**
   * 按首个仍在列表中的锚点恢复视口偏移，并在需要时扩展或回收尾部留白。
   *
   * @param refresh - 是否在前插后重捕锚点（保留原锚条目优先，不因新条目露出而切换）。
   * @returns 视口 `scrollTop` 是否发生变更。
   */
  public restore(refresh = false): boolean {
    const content = this.source.getContent();
    const viewport = this.source.getViewport();
    if (!content || !viewport) return false;
    const top = viewport.scrollTop;
    const result = this.applyOffset(content, viewport, top);
    this.trimSpacer();
    // 顶部 0 钳制导致实际视口偏移已变化时必须刷新锚点，防止后续前插把历史差值一次性补回造成突跳。
    if (refresh || !result || result.clampedToStart) {
      this.capture(result?.element);
    }
    return viewport.scrollTop !== top;
  }

  private applyOffset(
    content: HTMLElement,
    viewport: HTMLElement,
    top: number,
  ): { element: HTMLElement; clampedToStart: boolean } | null {
    const viewportTop = viewport.getBoundingClientRect().top;
    for (const saved of this.anchors) {
      const element = this.source.getMessage(saved.id) ?? saved.element;
      if (element.parentElement !== content) continue;
      const rect = element.getBoundingClientRect();
      if (rect.height <= 0) continue;
      const rawTarget = top + rect.top - viewportTop - saved.viewportTop;
      const target = Math.max(0, rawTarget);
      const clampedToStart = rawTarget < -SCROLL_EPSILON;
      if (Math.abs(target - top) <= SCROLL_EPSILON) return { element, clampedToStart };
      if (target > getMaxScrollTop(viewport)) {
        this.spacer.resize(
          computeSpacerHeight({
            content,
            scrollTop: target,
            spacer: this.spacer.element,
            viewport,
          }),
        );
      }
      viewport.scrollTop = target;
      return { element, clampedToStart };
    }
    return null;
  }
}

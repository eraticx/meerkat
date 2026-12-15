import { useEffect, useRef } from "react";

import { translateText, useLocaleStore } from "@/lib/i18n";

const SKIP_SELECTOR = "pre,code,textarea,[data-turn-message-id],[data-locale-skip],.select-text";
const TRANSLATABLE_ATTRIBUTES = ["aria-label", "title", "placeholder"] as const;

interface LocaleProviderProps {
  readonly children: React.ReactNode;
}

/**
 * 同步文档语言并为未接入 `t()` 的中文静态文案做增量 DOM 翻译。
 * 简体中文为源语言，仅在从英文切回时做一次全量恢复，不常驻 `#root` 全子树 `MutationObserver`。
 */
export function LocaleProvider({ children }: LocaleProviderProps) {
  const locale = useLocaleStore((state) => state.locale);
  const translatedDomRef = useRef(false);

  useEffect(() => {
    document.documentElement.lang = locale === "zh-CN" ? "zh-CN" : "en";
    const root = document.getElementById("root");
    if (!root) return;

    const translateTree = (node: Node, checkAncestors: boolean): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (checkAncestors && node.parentElement?.closest(SKIP_SELECTOR)) return;
        const value = node.nodeValue;
        if (value) {
          const translated = translateText(value, locale);
          if (translated !== value) node.nodeValue = translated;
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const element = node as Element;
      if (checkAncestors ? element.closest(SKIP_SELECTOR) : element.matches(SKIP_SELECTOR)) return;
      for (const attribute of TRANSLATABLE_ATTRIBUTES) {
        const value = element.getAttribute(attribute);
        if (value) {
          const translated = translateText(value, locale);
          if (translated !== value) element.setAttribute(attribute, translated);
        }
      }
      for (const child of element.childNodes) translateTree(child, false);
    };

    if (locale === "zh-CN") {
      if (translatedDomRef.current) {
        translateTree(root, false);
        translatedDomRef.current = false;
      }
      return;
    }

    translatedDomRef.current = true;
    translateTree(root, false);
    const observer = new MutationObserver((records) => {
      const pending = new Set<Node>();
      for (const record of records) {
        if (record.type === "characterData") pending.add(record.target);
        else for (const node of record.addedNodes) pending.add(node);
      }
      for (const node of pending) {
        if (node.isConnected) translateTree(node, true);
      }
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [locale]);

  return children;
}

import { useEffect } from "react";

import { translateText, useLocaleStore } from "@/lib/i18n";

interface LocaleProviderProps {
  readonly children: React.ReactNode;
}

/** Applies the persisted UI language before mounting the desktop application. */
export function LocaleProvider({ children }: LocaleProviderProps) {
  const locale = useLocaleStore((state) => state.locale);

  useEffect(() => {
    document.documentElement.lang = locale === "zh-CN" ? "zh-CN" : "en";
    const root = document.getElementById("root");
    if (!root) return;
    const translateNode = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (
          node.parentElement?.closest(
            "pre,code,textarea,[data-turn-message-id],[data-locale-skip],.select-text",
          )
        ) {
          return;
        }
        const value = node.nodeValue;
        if (value) {
          const translated = translateText(value, locale);
          if (translated !== value) node.nodeValue = translated;
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const element = node as Element;
      if (
        element.closest("pre,code,textarea,[data-turn-message-id],[data-locale-skip],.select-text")
      )
        return;
      for (const attribute of ["aria-label", "title", "placeholder"]) {
        const value = element.getAttribute(attribute);
        if (value) {
          const translated = translateText(value, locale);
          if (translated !== value) element.setAttribute(attribute, translated);
        }
      }
      for (const child of element.childNodes) translateNode(child);
    };
    translateNode(root);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "characterData") translateNode(record.target);
        else for (const node of record.addedNodes) translateNode(node);
      }
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [locale]);

  return children;
}

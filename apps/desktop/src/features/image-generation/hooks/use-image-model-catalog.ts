import { useEffect, useRef, useState } from "react";
import { listImageModels } from "@meerkat/local-client";
import type { ImageModelCapability } from "@meerkat/protocol";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

/**
 * 按需加载图片模型及三项能力；刷新保留有效选择，卸载后忽略回执。
 * @param needed - 当前创作或历史视图是否需要模型目录。
 * @param onError - 报告当前页面的可读加载错误。
 * @returns 模型目录、可更新的选择和显式刷新入口，不发起图片生成。
 */
export function useImageModelCatalog(needed: boolean, onError: (message: string) => void) {
  const [models, setModels] = useState<ImageModelCapability[]>([]);
  const [selection, setSelectionValue] = useState("");
  const loaded = useRef(false);
  const loading = useRef(false);
  const mounted = useRef(true);
  const reportError = useRef(onError);
  reportError.current = onError;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadModels = () => {
    if (loading.current) return;
    loading.current = true;
    void listImageModels()
      .then((catalog) => {
        if (!mounted.current) return;
        loaded.current = true;
        setModels(catalog);
        setSelectionValue((current) =>
          catalog.some((model) => `${model.providerId}:${model.modelId}` === current)
            ? current
            : catalog[0]
              ? `${catalog[0].providerId}:${catalog[0].modelId}`
              : "",
        );
      })
      .catch((error: unknown) => {
        if (mounted.current) reportError.current(chatWorkspaceErrorMessage(error));
      })
      .finally(() => {
        loading.current = false;
      });
  };
  useEffect(() => {
    if (needed && !loaded.current) loadModels();
  }, [needed]);

  return { models, selection, setSelectionValue, loadModels };
}

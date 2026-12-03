import { useCallback, useEffect, useState } from "react";

import {
  lastUsedModelSchema,
  permissionModeSchema,
  piThinkingLevelSchema,
  type LastUsedModel,
  type ModelProvider,
  type PermissionMode,
  type PiThinkingLevel,
  type Session,
} from "@meerkat/protocol";

import { resolveInitialModel, resolveModelThinkingLevels } from "./session-model-selection";

const STORAGE_KEY = "meerkat.chat.last-session-settings";

/** 最近使用的会话控制项；null 思考强度表示采用模型默认值。 */
interface LastSessionSettings {
  readonly modelSelection: LastUsedModel | null;
  readonly permissionMode: PermissionMode;
  readonly thinkingLevel: PiThinkingLevel | null;
}

const DEFAULT_SETTINGS: LastSessionSettings = {
  modelSelection: null,
  permissionMode: "auto-approve",
  thinkingLevel: null,
};

/** 读取并校验本地控制项；缺失或损坏的字段回退到初始值。 */
function readLastSessionSettings(): LastSessionSettings {
  const stored = window.localStorage.getItem(STORAGE_KEY);
  if (!stored) return DEFAULT_SETTINGS;
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== "object") return DEFAULT_SETTINGS;
    const values = parsed as Record<string, unknown>;
    return {
      modelSelection: lastUsedModelSchema.safeParse(values["modelSelection"]).data ?? null,
      permissionMode:
        permissionModeSchema.safeParse(values["permissionMode"]).data ?? "auto-approve",
      thinkingLevel: piThinkingLevelSchema.safeParse(values["thinkingLevel"]).data ?? null,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/**
 * 保存当前权限、模型和思考强度，供新建会话及下一次启动使用。
 * @param session 当前历史会话；null 表示空白会话，沿用最近设置。
 * @returns 控制项、状态更新函数及模型可用性校验函数；无效选择回退到可用模型及默认强度。
 */
export function useLastSessionSettings(session: Session | null) {
  const [settings, setSettings] = useState(readLastSessionSettings);

  useEffect(() => {
    if (!session) return;
    setSettings((current) => ({
      permissionMode: session.permissionMode,
      thinkingLevel: session.thinkingLevel,
      modelSelection: session.model
        ? { providerId: session.model.provider, modelId: session.model.modelId }
        : current.modelSelection,
    }));
  }, [session]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  }, [settings]);

  const setModelSelection = useCallback((modelSelection: LastUsedModel | null) => {
    setSettings((current) => ({ ...current, modelSelection }));
  }, []);
  const setPermissionMode = useCallback((permissionMode: PermissionMode) => {
    setSettings((current) => ({ ...current, permissionMode }));
  }, []);
  const setThinkingLevel = useCallback((thinkingLevel: PiThinkingLevel | null) => {
    setSettings((current) => ({ ...current, thinkingLevel }));
  }, []);

  // 配置加载后才校验模型和强度；重新加载时使用当前选择，避免覆盖较新的设置。
  const validateModelSelection = useCallback(
    (providers: readonly ModelProvider[], lastUsedModel: LastUsedModel | null) => {
      setSettings((current) => {
        const modelSelection = resolveInitialModel(
          providers,
          current.modelSelection ?? lastUsedModel,
        );
        const sameModel =
          modelSelection?.providerId === current.modelSelection?.providerId &&
          modelSelection?.modelId === current.modelSelection?.modelId;
        const thinkingLevels = resolveModelThinkingLevels(providers, modelSelection);
        return {
          ...current,
          modelSelection,
          thinkingLevel:
            sameModel && thinkingLevels.includes(current.thinkingLevel ?? "off")
              ? current.thinkingLevel
              : null,
        };
      });
    },
    [],
  );

  return {
    ...settings,
    setModelSelection,
    setPermissionMode,
    setThinkingLevel,
    validateModelSelection,
  };
}

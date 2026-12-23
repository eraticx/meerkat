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

import { resolveInitialModel, resolveModelThinkingSettings } from "./session-model-selection";

const STORAGE_KEY = "meerkat.chat.last-session-settings";

/** 最近使用的会话控制项；null 表示没有可沿用的思考等级。 */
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
 * 记住会话控件，并将草稿的显式思考选择和所选模型的默认等级分开。
 * @param session 当前已保存会话；null 表示空白会话。
 * @param providers 当前模型配置，用于决定可选和默认等级。
 * @returns 已显示的控件、创建时的显式等级以及选择和校验方法。
 */
export function useLastSessionSettings(
  session: Session | null,
  providers: readonly ModelProvider[],
) {
  const [settings, setSettings] = useState(readLastSessionSettings);
  const [draftThinking, setDraftThinking] = useState<{
    readonly model: LastUsedModel;
    readonly level: PiThinkingLevel;
  } | null>(null);
  const { modelSelection, thinkingLevel } = settings;
  const { thinkingLevels, defaultThinkingLevel } = resolveModelThinkingSettings(
    providers,
    modelSelection,
  );
  const draftOverride =
    draftThinking &&
    draftThinking.model.providerId === modelSelection?.providerId &&
    draftThinking.model.modelId === modelSelection?.modelId &&
    thinkingLevels.includes(draftThinking.level)
      ? draftThinking.level
      : null;
  // 有模型默认值时，不把其他会话的实际等级当作新会话的显式选择。
  const initialThinkingLevel =
    draftOverride ?? (defaultThinkingLevel === undefined ? thinkingLevel : null);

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
    setDraftThinking(null);
    setSettings((current) => ({ ...current, modelSelection }));
  }, []);
  const setPermissionMode = useCallback((permissionMode: PermissionMode) => {
    setSettings((current) => ({ ...current, permissionMode }));
  }, []);
  const setThinkingLevel = useCallback((thinkingLevel: PiThinkingLevel | null) => {
    setSettings((current) => ({ ...current, thinkingLevel }));
  }, []);
  const setDraftThinkingLevel = (level: PiThinkingLevel) => {
    if (modelSelection) setDraftThinking({ model: modelSelection, level });
    if (defaultThinkingLevel === undefined) setThinkingLevel(level);
  };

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
        const { thinkingLevels } = resolveModelThinkingSettings(providers, modelSelection);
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
    thinkingLevel: session ? thinkingLevel : (initialThinkingLevel ?? defaultThinkingLevel ?? null),
    thinkingLevels,
    initialThinkingLevel,
    setModelSelection,
    setPermissionMode,
    setThinkingLevel,
    setDraftThinkingLevel,
    resetDraftThinking: () => setDraftThinking(null),
    validateModelSelection,
  };
}

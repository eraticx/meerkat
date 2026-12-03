import { create } from "zustand";

import type {
  Agent,
  CommandPermissionRule,
  ListModelProviderModelCardsResponse,
  McpServer,
  McpServerDetail,
  ModelProvider,
  ModelProviderAvailableModel,
  ModelProviderDetail,
  ModelProviderModel,
  ModelReference,
  QuickModelSettings,
} from "@meerkat/protocol";

import { resolveStateUpdate, type StateUpdate } from "@/lib/store-utils";

export type ProviderFormState =
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly provider: ModelProviderDetail }
  | null;

/** 模型表单会话，新增时可预填同一次选择的上游模型 ID。 */
export type ModelFormState =
  | {
      readonly kind: "create";
      readonly providerId: string;
      readonly catalog: ListModelProviderModelCardsResponse;
      readonly initialModelId: string | undefined;
    }
  | {
      readonly kind: "edit";
      readonly providerId: string;
      readonly model: ModelProviderModel;
      readonly catalog: ListModelProviderModelCardsResponse;
    }
  | null;

export interface DeletingModelState {
  readonly providerId: string;
  readonly model: ModelProviderModel;
}

export type McpServerFormState =
  { readonly kind: "create" } | { readonly kind: "edit"; readonly server: McpServerDetail } | null;

interface AgentSettingsState {
  agents: Agent[];
  editingAgent: Agent | "create" | null;
  deletingAgent: Agent | null;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
}

interface ModelSettingsState {
  providers: ModelProvider[];
  quick: ModelReference | null;
  selectedProviderId: string | null;
  providerFormState: ProviderFormState;
  modelFormState: ModelFormState;
  deletingModel: DeletingModelState | null;
  deletingProvider: ModelProvider | null;
  catalogs: Readonly<Record<string, ListModelProviderModelCardsResponse>>;
  availableModels: Readonly<Record<string, readonly ModelProviderAvailableModel[]>>;
  isLoading: boolean;
  isSaving: boolean;
  loadingProviderId: string | null;
  loadingCatalogProviderId: string | null;
  loadingAvailableModelsProviderId: string | null;
  error: string | null;
}

/** Independent state for the default-model page; failed selections remain available for retry. */
interface DefaultModelsSettingsState {
  providers: ModelProvider[];
  quick: ModelReference | null;
  isLoading: boolean;
  isSaving: boolean;
  isSaved: boolean;
  error: string | null;
  failedRequest: QuickModelSettings | null;
}

interface McpSettingsState {
  servers: McpServer[];
  formState: McpServerFormState;
  deletingServer: McpServer | null;
  isLoading: boolean;
  isSaving: boolean;
  loadingServerId: string | null;
  testingServerId: string | null;
  testResult: { readonly serverId: string; readonly toolCount: number } | null;
  error: string | null;
}

interface PermissionSettingsState {
  rules: CommandPermissionRule[];
  editingRule: CommandPermissionRule | null;
  isCreatingRule: boolean;
  deletingRule: CommandPermissionRule | null;
  commandDraft: string;
  isLoading: boolean;
  isSaving: boolean;
  pageError: string | null;
  editError: string | null;
}

interface PersonalizationSettingsState {
  content: string;
  savedContent: string;
  isLoading: boolean;
  isSaving: boolean;
  isSaved: boolean;
  error: string | null;
}

export type UpdatePhase =
  | "idle"
  | "checking"
  | "current"
  | "check-failed"
  | "available"
  | "downloading"
  | "installing"
  | "install-failed";

interface AppUpdateState {
  phase: UpdatePhase;
  updateVersion: string | null;
  progress: number | null;
  error: string | null;
}

interface SettingsState {
  agent: AgentSettingsState;
  model: ModelSettingsState;
  defaultModels: DefaultModelsSettingsState;
  mcp: McpSettingsState;
  permission: PermissionSettingsState;
  personalization: PersonalizationSettingsState;
  appUpdate: AppUpdateState;
}

interface SettingsActions {
  setAgentField: <K extends keyof AgentSettingsState>(
    field: K,
    update: StateUpdate<AgentSettingsState[K]>,
  ) => void;
  resetAgent: () => void;
  setModelField: <K extends keyof ModelSettingsState>(
    field: K,
    update: StateUpdate<ModelSettingsState[K]>,
  ) => void;
  resetModel: () => void;
  setDefaultModelsField: <K extends keyof DefaultModelsSettingsState>(
    field: K,
    update: StateUpdate<DefaultModelsSettingsState[K]>,
  ) => void;
  resetDefaultModels: () => void;
  setMcpField: <K extends keyof McpSettingsState>(
    field: K,
    update: StateUpdate<McpSettingsState[K]>,
  ) => void;
  resetMcp: () => void;
  setPermissionField: <K extends keyof PermissionSettingsState>(
    field: K,
    update: StateUpdate<PermissionSettingsState[K]>,
  ) => void;
  resetPermission: () => void;
  setPersonalizationField: <K extends keyof PersonalizationSettingsState>(
    field: K,
    update: StateUpdate<PersonalizationSettingsState[K]>,
  ) => void;
  resetPersonalization: () => void;
  setAppUpdateField: <K extends keyof AppUpdateState>(
    field: K,
    update: StateUpdate<AppUpdateState[K]>,
  ) => void;
  resetAppUpdate: () => void;
}

const initialAgentState = (): AgentSettingsState => ({
  agents: [],
  editingAgent: null,
  deletingAgent: null,
  isLoading: true,
  isSaving: false,
  error: null,
});

const initialModelState = (): ModelSettingsState => ({
  providers: [],
  quick: null,
  selectedProviderId: null,
  providerFormState: null,
  modelFormState: null,
  deletingModel: null,
  deletingProvider: null,
  catalogs: {},
  availableModels: {},
  isLoading: true,
  isSaving: false,
  loadingProviderId: null,
  loadingCatalogProviderId: null,
  loadingAvailableModelsProviderId: null,
  error: null,
});

const initialDefaultModelsState = (): DefaultModelsSettingsState => ({
  providers: [],
  quick: null,
  isLoading: true,
  isSaving: false,
  isSaved: false,
  error: null,
  failedRequest: null,
});

const initialMcpState = (): McpSettingsState => ({
  servers: [],
  formState: null,
  deletingServer: null,
  isLoading: true,
  isSaving: false,
  loadingServerId: null,
  testingServerId: null,
  testResult: null,
  error: null,
});

const initialPermissionState = (): PermissionSettingsState => ({
  rules: [],
  editingRule: null,
  isCreatingRule: false,
  deletingRule: null,
  commandDraft: "",
  isLoading: true,
  isSaving: false,
  pageError: null,
  editError: null,
});

const initialPersonalizationState = (): PersonalizationSettingsState => ({
  content: "",
  savedContent: "",
  isLoading: true,
  isSaving: false,
  isSaved: false,
  error: null,
});

const initialAppUpdateState = (): AppUpdateState => ({
  phase: "checking",
  updateVersion: null,
  progress: null,
  error: null,
});

/** Route-scoped settings data with independent slices and reset actions per settings page. */
export const useSettingsStore = create<SettingsState & SettingsActions>()((set) => ({
  agent: initialAgentState(),
  model: initialModelState(),
  defaultModels: initialDefaultModelsState(),
  mcp: initialMcpState(),
  permission: initialPermissionState(),
  personalization: initialPersonalizationState(),
  appUpdate: initialAppUpdateState(),
  setAgentField: (field, update) =>
    set((state) => ({ agent: updateField(state.agent, field, update) })),
  resetAgent: () => set({ agent: initialAgentState() }),
  setModelField: (field, update) =>
    set((state) => ({ model: updateField(state.model, field, update) })),
  resetModel: () => set({ model: initialModelState() }),
  setDefaultModelsField: (field, update) =>
    set((state) => ({ defaultModels: updateField(state.defaultModels, field, update) })),
  resetDefaultModels: () => set({ defaultModels: initialDefaultModelsState() }),
  setMcpField: (field, update) => set((state) => ({ mcp: updateField(state.mcp, field, update) })),
  resetMcp: () => set({ mcp: initialMcpState() }),
  setPermissionField: (field, update) =>
    set((state) => ({ permission: updateField(state.permission, field, update) })),
  resetPermission: () => set({ permission: initialPermissionState() }),
  setPersonalizationField: (field, update) =>
    set((state) => ({ personalization: updateField(state.personalization, field, update) })),
  resetPersonalization: () => set({ personalization: initialPersonalizationState() }),
  setAppUpdateField: (field, update) =>
    set((state) => ({ appUpdate: updateField(state.appUpdate, field, update) })),
  resetAppUpdate: () => set({ appUpdate: initialAppUpdateState() }),
}));

function updateField<T, K extends keyof T>(state: T, field: K, update: StateUpdate<T[K]>): T {
  return { ...state, [field]: resolveStateUpdate(state[field], update) };
}

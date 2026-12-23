import {
  lazyStream,
  type Api,
  type Context,
  type Model,
  type StreamOptions,
} from "@earendil-works/pi-ai";
import { ModelRuntime, type AgentSession } from "@earendil-works/pi-coding-agent";

import type { ModelReference } from "@meerkat/protocol";
import type { ModelProviderService, ResolvedSessionModel } from "../../model/configure.js";
import { SessionModelNotFoundError } from "../errors.js";
import { ImageGenerationModels } from "../../image-generation/models.js";

/** Registers Meerkat-configured providers in one Pi-native model runtime. */
export class SessionModelRuntime {
  public readonly images: ImageGenerationModels;
  private readonly registered = new Map<string, Map<string, ResolvedSessionModel>>();

  private constructor(
    public readonly runtime: ModelRuntime,
    private readonly models: ModelProviderService,
  ) {
    this.images = new ImageGenerationModels(runtime, models);
  }

  /** Creates an isolated Pi model registry without reading Pi credential files. */
  public static async create(models: ModelProviderService): Promise<SessionModelRuntime> {
    const runtime = await ModelRuntime.create({
      modelsPath: null,
      refreshOnCreate: false,
      allowModelNetwork: false,
    });
    return new SessionModelRuntime(runtime, models);
  }

  /**
   * Registers one enabled Meerkat model for Session use.
   * @param providerId - Configured provider ID.
   * @param modelId - Configured model ID under that provider.
   * @returns Pi model and its configured default level, or null when unavailable.
   */
  public async resolve(
    providerId: string,
    modelId: string,
  ): Promise<Pick<ResolvedSessionModel, "model" | "defaultThinkingLevel"> | null> {
    const resolved = await this.models.selectSessionModel(providerId, modelId);
    if (!resolved) return null;
    await this.register(resolved);
    return {
      model: this.runtime.getModel(providerId, modelId) ?? resolved.model,
      defaultThinkingLevel: resolved.defaultThinkingLevel,
    };
  }

  /** Resolves the configured default model and registers it in Pi. */
  public async resolveDefault(): Promise<Model<Api> | null> {
    const resolved = await this.models.resolveDefaultSessionModel();
    if (!resolved) return null;
    await this.register(resolved);
    return this.runtime.getModel(resolved.providerId, resolved.modelId) ?? resolved.model;
  }

  /**
   * Resolves human-readable model identity for the system prompt's `model` section, replacing
   * Meerkat's internal configuration UUIDs with the configured external model ID and provider name.
   * @param providerId - Internal provider configuration ID on `session.model.provider`.
   * @param modelId - Internal model configuration ID on `session.model.id`.
   * @returns External `{ id, name, provider }` metadata, or null when the configuration is missing.
   */
  public resolvePromptModelIdentity(
    providerId: string,
    modelId: string,
  ): { readonly id: string; readonly name: string; readonly provider: string } | null {
    const provider = this.models.listProviders().find((candidate) => candidate.id === providerId);
    const configured = provider?.models.find((candidate) => candidate.id === modelId);
    if (!provider || !configured) return null;
    return {
      id: configured.modelId,
      name: configured.label,
      provider: provider.name,
    };
  }

  /**
   * Resolves a task-local quick model without registering it or recording a Session choice.
   * @param associated - Optional Session model used by title tasks before last-used fallback.
   * @returns A captured client for direct auxiliary streaming, or null when unavailable.
   */
  public resolveQuickTaskModel(associated?: ModelReference): ResolvedSessionModel | null {
    return this.models.resolveQuickTaskModel(associated);
  }

  /**
   * Switches a live Session to a different model and applies its configured default, if any.
   * @param session - Live Session whose Host already holds the mutation lock.
   * @param providerId - Configured provider ID; modelId identifies its configured model.
   * @throws {SessionModelNotFoundError} When the selection is unavailable; Pi auth errors propagate.
   */
  public async selectModel(
    session: AgentSession,
    providerId: string,
    modelId: string,
  ): Promise<void> {
    const selection = await this.resolve(providerId, modelId);
    if (!selection) throw new SessionModelNotFoundError();
    if (session.model?.provider === providerId && session.model.id === modelId) return;
    await session.setModel(selection.model);
    if (selection.defaultThinkingLevel !== undefined) {
      session.setThinkingLevel(selection.defaultThinkingLevel);
    }
  }

  /**
   * Applies a requested level after refreshing the live Session's model constraints.
   * @param session - Live Session whose Host already holds the mutation lock.
   * @param level - User choice; Pi clamps it and persists the effective level.
   * @returns Resolves after the change; propagates unavailable-model and Pi errors.
   */
  public setThinking(session: AgentSession, level: AgentSession["thinkingLevel"]): Promise<void> {
    return this.withModel(session, () => session.setThinkingLevel(level))();
  }

  /**
   * Wraps a Host operation with current model metadata, leaving thinking adjustment to Pi.
   * @param session - Live Session whose model must resolve to an enabled chat model.
   * @param task - Operation invoked after refresh, inside the Host's exclusive execution.
   * @returns A callback propagating task errors or an unavailable-model error.
   */
  public withModel<T>(session: AgentSession, task: () => T | Promise<T>): () => Promise<T> {
    return async () => {
      const current = session.model;
      if (current) {
        const selection = await this.resolve(current.provider, current.id);
        if (!selection) throw new SessionModelNotFoundError();
        if (JSON.stringify(selection.model) !== JSON.stringify(current)) {
          await session.setModel(selection.model);
        }
      }
      return task();
    };
  }

  /** Registers model-level routing across protocols while retaining public Session model IDs. */
  private async register(resolved: ResolvedSessionModel): Promise<void> {
    let providerModels = this.registered.get(resolved.providerId);
    if (!providerModels) {
      providerModels = new Map();
      this.registered.set(resolved.providerId, providerModels);
    }
    providerModels.set(resolved.modelId, resolved);

    const stream = (requestModel: Model<Api>, context: Context, options?: StreamOptions) =>
      lazyStream(requestModel, async () => {
        // Resolve the model's current endpoint and external ID on every request.
        const target = await this.models.selectSessionModel(resolved.providerId, requestModel.id);
        if (!target) throw new SessionModelNotFoundError();
        providerModels.set(requestModel.id, target);
        return target.streamSimple(requestModel, context, options);
      });

    // Pi's compatibility registration routes a custom stream for only one API.
    // A native provider keeps UUID routing intact when its models use different APIs.
    this.runtime.registerNativeProvider({
      id: resolved.providerId,
      name: resolved.model.provider,
      auth: {
        apiKey: {
          name: "Meerkat",
          resolve: async () => ({
            auth: { apiKey: resolved.apiKey ?? "meerkat-runtime" },
            source: "Meerkat",
          }),
        },
      },
      getModels: () => Array.from(providerModels.values(), (entry) => entry.model),
      stream,
      streamSimple: stream,
    });
    // Availability is consumed immediately by Session model selection; no network is allowed.
    await this.runtime.refresh({ allowNetwork: false, providers: [resolved.providerId] });
  }
}

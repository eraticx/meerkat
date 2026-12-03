import { isDeepStrictEqual } from "node:util";
import type { MeerkatConfig } from "../../storage/config.js";
import type { MeerkatConfigStore } from "../../storage/config-store.js";
import type { AgentPermissionContext } from "@meerkat/tool-execution";
import type { ToolApprovalDecision } from "@meerkat/protocol";
import type { SessionToolLifecycle } from "../tools/tool-lifecycle.js";
import type { SessionUiBridge } from "./ui-bridge.js";
import type { SessionRecord } from "../repository.js";
import { SessionUiRequestExpiredError } from "../errors.js";

interface AuthorizationOptions {
  configStore: MeerkatConfigStore;
  agentId: () => string;
  tools: SessionToolLifecycle;
  ui: SessionUiBridge;
  approved: Set<string>;
  isInvalid: () => boolean;
  changed: () => void;
  failed: (message?: string) => void;
}

/** Owns a Host's process-local authorization generation and its exact live approval dialogs. */
export class HostAuthorization {
  private revision = 0;
  private closed = false;
  private permissionContext: AgentPermissionContext | null = null;
  private readonly release: () => void;

  public constructor(private readonly options: AuthorizationOptions) {
    this.release = options.configStore.subscribe((previous, current) => {
      try {
        const agentId = options.agentId();
        if (authorizationConfigurationChanged(previous, current, agentId)) this.invalidate();
        if (!current.agents.some(({ id }) => id === agentId))
          options.failed("智能体配置已删除，请重新打开会话。");
      } catch {
        options.failed();
      }
    });
  }

  /** Captures one runtime generation; checks fail before preparation, first decision and dispatch. */
  public capture(): () => void {
    const revision = this.revision;
    return () => {
      if (this.closed || this.options.isInvalid() || revision !== this.revision)
        throw new Error("工具运行时已失效，请重新发起请求。");
    };
  }

  /** Binds the concrete policy object used by the current tool executor. */
  public bind(context: AgentPermissionContext): void {
    this.permissionContext = context;
  }

  /** Changes invalidate old permits before the shared permission object is updated. */
  public updateMetadata(previous: SessionRecord, current: SessionRecord): void {
    if (previous.permissionMode !== current.permissionMode || previous.agentId !== current.agentId)
      this.invalidate();
    if (this.permissionContext) this.permissionContext.mode = current.permissionMode;
  }

  /** Revokes pending and approved-but-undispatched permits, preserving persisted human decisions. */
  public invalidate(): void {
    this.revision += 1;
    this.options.changed();
    this.options.approved.clear();
    if (!this.options.isInvalid())
      this.options.ui.cancelApprovals(this.options.tools.invalidateApprovals("CONTEXT_CHANGED"));
  }

  /** 普通问答仅回答当前可见请求；工具审批使用持久审批接口。 */
  public respondToUi(id: string, response: Parameters<SessionUiBridge["respond"]>[1]): void {
    if (this.closed || this.options.isInvalid() || !this.options.ui.respond(id, response))
      throw new SessionUiRequestExpiredError();
  }

  /** Returns after the exact live callback has committed its durable decision. */
  public decideToolApproval(id: string, decision: ToolApprovalDecision): boolean {
    return (
      !this.closed &&
      !this.options.isInvalid() &&
      this.options.ui.decideApproval(id, decision.decision === "approve")
    );
  }

  /** Releases the configuration observer before Host disposal or failed initialization. */
  public dispose(): void {
    this.closed = true;
    this.release();
  }
}

/** Ignores display/default-model edits; compares only configuration affecting this Host's executors. */
export function authorizationConfigurationChanged(
  previous: MeerkatConfig,
  current: MeerkatConfig,
  agentId: string,
): boolean {
  return (
    !isDeepStrictEqual(
      previous.agents.find(({ id }) => id === agentId)?.toolPolicy,
      current.agents.find(({ id }) => id === agentId)?.toolPolicy,
    ) ||
    !isDeepStrictEqual(previous.commandPermissionRules, current.commandPermissionRules) ||
    !isDeepStrictEqual(previous.mcpServers, current.mcpServers) ||
    !isDeepStrictEqual(previous.models.providers, current.models.providers)
  );
}

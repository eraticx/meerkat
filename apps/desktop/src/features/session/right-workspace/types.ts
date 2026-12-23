import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type {
  PlanExecutionDetails,
  Project,
  ResponseFileChangesData,
  SaveSessionPlanRequest,
  SessionPlan,
  SessionPlanDocument,
} from "@meerkat/protocol";

import type { AddQuoteOptions } from "@/features/session/hooks/use-response-quotes";
import type { SessionPlanDraft } from "@/features/session/hooks/planning/use-session-plans";

/** Typed open requests: entity pages carry their ownership, ordinary pages need no fake parameters. */
export type RightTabRequest =
  | { readonly kind: "new" }
  | { readonly kind: "git" }
  | { readonly kind: "files" }
  | {
      readonly kind: "file";
      readonly projectId: string;
      readonly worktreePath: string | null;
      /** Effective primary root at opening time; root edits invalidate relative file references. */
      readonly rootPath: string;
      readonly path: string;
      readonly line: number | null;
      /** Changes for every click so repeated requests can restore the same source location. */
      readonly navigationId: string;
    }
  | { readonly kind: "trace" }
  | { readonly kind: "plan"; readonly sessionId: string; readonly planId: string }
  | {
      readonly kind: "response";
      readonly sessionId: string;
      readonly changes: ResponseFileChangesData;
      readonly path: string | null;
    };

/** Application composition context; the container never receives the complete Session workspace. */
export interface RightWorkspaceContext {
  readonly project: Project | null;
  readonly projectId: string | null;
  readonly worktreePath: string | null;
  readonly sessionId: string | null;
  readonly isRunning: boolean;
  /** 消费项目文件链接（含校验失败）；文件预览可同时提供相对链接的来源路径。 */
  readonly onOpenFileLink?: (target: string, sourcePath?: string) => boolean;
  readonly planning: {
    readonly plans: readonly SessionPlan[];
    readonly executions: readonly PlanExecutionDetails[];
    readonly drafts: Map<string, SessionPlanDraft>;
    readonly startingPlanId: string | null;
    readonly disabled: boolean;
    readonly quoteDisabled: boolean;
    readonly onAddQuote: (text: string, options?: AddQuoteOptions) => void;
    readonly onSave: (
      planId: string,
      value: SaveSessionPlanRequest,
    ) => Promise<SessionPlanDocument>;
    readonly onExecute: (planId: string, revision: string) => Promise<boolean>;
  };
}

/** Only identity, open parameters and optional display title belong to shared Tab state. */
export interface RightWorkspaceTab {
  readonly id: string;
  readonly request: RightTabRequest;
  readonly title?: string;
}

/** Synchronous close protection; false cancels closing without removing page state. */
export type TabCloseGuard = () => boolean;
export type RegisterTabCloseGuard = (guard: TabCloseGuard) => () => void;

/** Common lifecycle supplied to pages; inactive pages stay mounted but must suspend reading. */
export interface RightTabPageProps {
  readonly tab: RightWorkspaceTab;
  readonly context: RightWorkspaceContext;
  readonly active: boolean;
  readonly definitions: readonly RightPageDefinition[];
  readonly openTab: (request: RightTabRequest, replaceId?: string) => void;
  readonly onClose: () => void;
  /** Close after a completed business action, without invoking discard protection again. */
  readonly onComplete: () => void;
  readonly registerCloseGuard: RegisterTabCloseGuard;
  readonly setTitle: (title: string) => void;
}

/** Minimal built-in page registration, shared by the launcher, identity checks and rendering. */
export interface RightPageDefinition {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly launcher?: RightTabRequest;
  readonly unavailable?: (context: RightWorkspaceContext) => string | null;
  readonly reuseKey?: (request: RightTabRequest) => string;
  readonly isValid?: (request: RightTabRequest, context: RightWorkspaceContext) => boolean;
  /** A changed context key releases only that page's stale local state and pending requests. */
  readonly contextKey?: (context: RightWorkspaceContext) => string;
  readonly render: (props: RightTabPageProps) => ReactNode;
}

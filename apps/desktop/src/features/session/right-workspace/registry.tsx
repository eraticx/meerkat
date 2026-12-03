import {
  Activity,
  ClipboardList,
  FileDiff,
  FileText,
  Folder,
  FolderGit2,
  Plus,
} from "lucide-react";

import { NewTabPage } from "./new-tab-page";
import {
  FileTabPage,
  FilesTabPage,
  GitTabPage,
  PlanTabPage,
  ResponseTabPage,
  TraceTabPage,
} from "./page-adapters";
import { resolveProjectFilePath } from "@/features/project/lib/project-file-link";
import type { RightPageDefinition, RightTabRequest, RightWorkspaceContext } from "./types";

/** A root edit or working-tree switch resets workspace-bound pages, not other page kinds. */
function workspaceKey(context: RightWorkspaceContext): string {
  return JSON.stringify([
    context.projectId,
    context.worktreePath,
    context.project?.rootPath,
    context.project?.additionalRootPaths,
  ]);
}
const requiresProject = (context: RightWorkspaceContext) =>
  context.projectId ? null : "选择项目后使用此功能";

/**
 * Built-in page composition point: add the request type, component and one definition here.
 * The launcher, host and manager derive behavior from this map without feature-specific branches.
 */
export const rightWorkspacePages: Record<RightTabRequest["kind"], RightPageDefinition> = {
  new: {
    label: "新建标签页",
    icon: Plus,
    reuseKey: () => "new",
    render: (props) => <NewTabPage {...props} />,
  },
  git: {
    label: "Git",
    icon: FolderGit2,
    launcher: { kind: "git" },
    unavailable: requiresProject,
    reuseKey: () => "git",
    contextKey: workspaceKey,
    render: (props) => <GitTabPage {...props} />,
  },
  files: {
    label: "文件浏览器",
    icon: Folder,
    launcher: { kind: "files" },
    unavailable: requiresProject,
    contextKey: workspaceKey,
    render: (props) => <FilesTabPage {...props} />,
  },
  file: {
    label: "文件内容",
    icon: FileText,
    unavailable: requiresProject,
    contextKey: workspaceKey,
    reuseKey: (request) =>
      request.kind === "file"
        ? JSON.stringify([
            request.projectId,
            request.worktreePath,
            request.rootPath,
            /^[a-z]:[\\/]/i.test(request.rootPath) ? request.path.toLowerCase() : request.path,
          ])
        : "",
    isValid: (request, context) =>
      request.kind === "file" &&
      request.projectId === context.projectId &&
      request.worktreePath === context.worktreePath &&
      request.rootPath === (context.worktreePath ?? context.project?.rootPath) &&
      resolveProjectFilePath(
        request.path,
        request.rootPath,
        context.project?.additionalRootPaths,
      ) !== null,
    render: (props) =>
      props.tab.request.kind === "file" ? (
        <FileTabPage {...props} request={props.tab.request} />
      ) : null,
  },
  trace: {
    label: "执行记录",
    icon: Activity,
    launcher: { kind: "trace" },
    unavailable: (context) => (context.sessionId ? null : "选择会话后查看执行记录"),
    reuseKey: () => "trace",
    contextKey: (context) => context.sessionId ?? "",
    render: (props) => <TraceTabPage {...props} />,
  },
  plan: {
    label: "会话计划",
    icon: ClipboardList,
    reuseKey: (request) =>
      request.kind === "plan" ? `${request.sessionId}:${request.planId}` : "",
    isValid: (request, context) =>
      request.kind === "plan" && request.sessionId === context.sessionId,
    render: (props) =>
      props.tab.request.kind === "plan" ? (
        <PlanTabPage {...props} request={props.tab.request} />
      ) : null,
  },
  response: {
    label: "本次修改",
    icon: FileDiff,
    contextKey: workspaceKey,
    reuseKey: (request) =>
      request.kind === "response" ? `${request.sessionId}:${request.changes.targetEntryId}` : "",
    isValid: (request, context) =>
      request.kind === "response" && request.sessionId === context.sessionId,
    render: (props) =>
      props.tab.request.kind === "response" ? (
        <ResponseTabPage {...props} request={props.tab.request} />
      ) : null,
  },
};

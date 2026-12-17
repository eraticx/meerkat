import { useEffect, useState } from "react";
import { Clapperboard, FolderOpen, GitBranch } from "lucide-react";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { getProjectContext } from "@/features/project/api/projects";
import { WorktreeLocationMenu } from "@/features/project/components/worktree-location-menu";
import { t } from "@/lib/i18n";

/** 在输入框下显示项目、分支和当前会话的模型性能统计。 */
export function ComposerWorkspaceInfo({
  workspace,
  disabled = false,
}: {
  readonly workspace: SessionWorkspace;
  readonly disabled?: boolean;
}) {
  const projectId = workspace.projectId;
  const worktreePath = workspace.worktreePath;
  const isActive = workspace.view?.isActive ?? false;
  const project = workspace.projects.find(({ id }) => id === projectId);
  const scope = `${projectId}:${worktreePath}:${project?.rootPath}`;
  // 视频创作项目不使用 Git，隐藏分支与工作树入口。
  const usesGit = project?.type !== "video";
  const [context, setContext] = useState<{ scope: string; label: string } | null>(null);

  useEffect(() => {
    if (!projectId || !usesGit) return;
    let controller: AbortController | null = null;
    const refresh = () => {
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      void getProjectContext(projectId, signal, worktreePath)
        .then(({ gitBranch, available }) => {
          if (!signal.aborted) {
            setContext({
              scope,
              label: !available ? "项目不可用" : (gitBranch ?? "无 Git 分支"),
            });
          }
        })
        .catch(() => {
          if (!signal.aborted) setContext({ scope, label: "分支不可用" });
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [projectId, worktreePath, scope, isActive, usesGit]);

  const branchLabel = context?.scope === scope ? context.label : "读取分支...";
  const averageFirstTokenMs = workspace.view?.performance?.averageFirstTokenMs ?? null;
  const tokensPerSecond = workspace.view?.performance?.tokensPerSecond ?? null;
  // 固定单行高度与工作位置按钮对齐，避免普通/项目对话切换或分支名变化时输入框上下跳动。
  return (
    <div className="mt-3 flex h-7 min-w-0 items-center gap-x-5 overflow-x-clip text-xs text-muted-foreground">
      <span className="flex min-w-0 max-w-[50%] items-center gap-2" title={project?.rootPath}>
        {usesGit ? (
          <FolderOpen className="size-4 shrink-0" aria-hidden="true" />
        ) : (
          <Clapperboard className="size-4 shrink-0" aria-hidden="true" />
        )}
        <span className="truncate">
          {projectId ? (project?.name ?? "项目不可用") : "不指定工作区"}
        </span>
      </span>
      {project && usesGit ? (
        <WorktreeLocationMenu
          key={`${scope}:${workspace.selectedSessionId ?? "draft"}`}
          project={project}
          workspace={workspace}
          disabled={
            disabled ||
            workspace.isMutating ||
            isActive ||
            Boolean(workspace.view?.steering.length || workspace.view?.followUp.length)
          }
        />
      ) : null}
      {projectId && usesGit ? (
        <span className="flex min-w-0 items-center gap-2" title={branchLabel}>
          <GitBranch className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{branchLabel}</span>
        </span>
      ) : null}
      <dl className="ml-auto flex shrink-0 items-center gap-4 whitespace-nowrap text-[11px] tabular-nums">
        <div
          className="flex items-center gap-1"
          title={t(
            "当前会话最近 20 次成功模型调用的平均首 token 耗时，包含思考、工具名称与参数输出；采集关闭、丢弃和过期会影响样本",
          )}
        >
          <dt>{t("首 token 平均")}</dt>
          <dd className="text-foreground/70">
            {averageFirstTokenMs === null ? "--" : `${(averageFirstTokenMs / 1_000).toFixed(1)}s`}
          </dd>
        </div>
        <div
          className="flex items-center gap-1"
          title={t(
            "当前会话最近 20 次有效模型调用的累计输出 token 数（含思考）/ 累计整次调用耗时（调用开始到消息结束，含首 token 等待），每次有效模型调用提交后更新；缺少输出用量的样本跳过，无有效样本时显示 --",
          )}
        >
          <dt>{t("平均速度")}</dt>
          <dd className="text-foreground/70">
            {tokensPerSecond === null ? "--" : `${Math.round(tokensPerSecond)} token/s`}
          </dd>
        </div>
      </dl>
    </div>
  );
}

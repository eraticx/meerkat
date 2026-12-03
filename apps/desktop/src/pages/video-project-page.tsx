import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, LoaderCircle } from "lucide-react";
import { Link, useParams } from "react-router";

import type { Project } from "@meerkat/protocol";

import { Button, buttonVariants } from "@/components/ui/button";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { getProjectContext, listProjects } from "@/features/project/api/projects";
import { VideoCanvas } from "@/features/video-canvas/components/video-canvas";

type PageState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; projects: Project[]; available: boolean };

/**
 * 视频项目路由页，以 URL 中的项目 ID 为准，支持刷新与直接进入。
 * 保留项目类型、归档及目录检查，通过后加载独立图片画布；
 * 不修改聊天会话的项目归属，也不创建 Pi Session。
 */
export function VideoProjectPage() {
  const { projectId = "" } = useParams();
  const [state, setState] = useState<PageState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "loading" });
    void (async () => {
      try {
        const projects = await listProjects(controller.signal);
        const current = projects.find(({ id }) => id === projectId);
        const available =
          current?.type === "video"
            ? (await getProjectContext(projectId, controller.signal)).available
            : false;
        if (!controller.signal.aborted) setState({ kind: "ready", projects, available });
      } catch (cause) {
        if (!controller.signal.aborted)
          setState({ kind: "error", message: chatWorkspaceErrorMessage(cause) });
      }
    })();
    return () => controller.abort();
  }, [projectId, reloadToken]);

  if (state.kind === "loading") {
    return (
      <Shell>
        <LoaderCircle className="size-5 animate-spin" role="status" aria-label="加载视频项目" />
      </Shell>
    );
  }
  if (state.kind === "error") {
    return (
      <Notice title="无法加载视频项目" description={state.message}>
        <Button variant="outline" onClick={() => setReloadToken((value) => value + 1)}>
          重试
        </Button>
      </Notice>
    );
  }

  const project = state.projects.find(({ id }) => id === projectId);
  if (!project) return <Notice title="项目不存在" description="该项目可能已被移除。" />;
  if (project.type !== "video" || !project.videoConfig)
    return <Notice title="不是视频创作项目" description="视频画布仅适用于视频创作项目。" />;
  if (project.archived)
    return (
      <Notice title="项目已归档" description="请先在设置的归档管理中恢复该项目，再继续编辑。">
        <Link to="/settings/archived" className={buttonVariants({ variant: "outline" })}>
          前往归档管理
        </Link>
      </Notice>
    );
  if (!state.available)
    return (
      <Notice title="项目目录不可用" description={`目录可能已被移动或删除：${project.rootPath}`}>
        <Button variant="outline" onClick={() => setReloadToken((value) => value + 1)}>
          重新检查
        </Button>
      </Notice>
    );

  return <VideoCanvas key={projectId} projectId={projectId} title={project.name} />;
}

function Shell({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-full min-h-[600px] min-w-[800px] flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
      {children}
    </div>
  );
}

function Notice({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <Shell>
      <h1 className="text-base font-semibold text-foreground">{title}</h1>
      <p className="max-w-md text-center text-sm break-all">{description}</p>
      <div className="flex gap-2">
        {children}
        <Link to="/" className={buttonVariants({ variant: "ghost" })}>
          <ArrowLeft />
          返回工作台
        </Link>
      </div>
    </Shell>
  );
}

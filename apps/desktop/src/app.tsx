import { lazy, Suspense, useEffect } from "react";
import { LoaderCircle } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";

import { AppNavigationProvider } from "@/components/app-navigation-provider";
import { BackendLogNotice } from "@/components/backend-log-notice";
import { TitlebarNavigation } from "@/components/titlebar-navigation";
import { useSessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { checkForAppUpdate } from "@/lib/app-update";
import { t, useLocaleStore } from "@/lib/i18n";

const CHECK_FOR_UPDATES_EVENT = "meerkat://check-for-updates";
const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

// 聊天视图按路由加载，会话状态仍由 App 持有。
const ChatPage = lazy(() =>
  import("@/pages/chat-page").then(({ ChatPage }) => ({ default: ChatPage })),
);
const AboutSettingsPage = lazy(() =>
  import("@/pages/about-settings-page").then(({ AboutSettingsPage }) => ({
    default: AboutSettingsPage,
  })),
);
const AgentSettingsPage = lazy(() =>
  import("@/pages/agent-settings-page").then(({ AgentSettingsPage }) => ({
    default: AgentSettingsPage,
  })),
);
const ModelSettingsPage = lazy(() =>
  import("@/pages/model-settings-page").then(({ ModelSettingsPage }) => ({
    default: ModelSettingsPage,
  })),
);
const McpSettingsPage = lazy(() =>
  import("@/pages/mcp-settings-page").then(({ McpSettingsPage }) => ({
    default: McpSettingsPage,
  })),
);
const LanguageSettingsPage = lazy(() =>
  import("@/pages/language-settings-page").then(({ LanguageSettingsPage }) => ({
    default: LanguageSettingsPage,
  })),
);
const PersonalizationSettingsPage = lazy(() =>
  import("@/pages/personalization-settings-page").then(({ PersonalizationSettingsPage }) => ({
    default: PersonalizationSettingsPage,
  })),
);
const PermissionSettingsPage = lazy(() =>
  import("@/pages/permission-settings-page").then(({ PermissionSettingsPage }) => ({
    default: PermissionSettingsPage,
  })),
);
const ArchivedSettingsPage = lazy(() =>
  import("@/pages/archived-settings-page").then(({ ArchivedSettingsPage }) => ({
    default: ArchivedSettingsPage,
  })),
);
const VideoProjectPage = lazy(() =>
  import("@/pages/video-project-page").then(({ VideoProjectPage }) => ({
    default: VideoProjectPage,
  })),
);
const SettingsPage = lazy(() =>
  import("@/pages/settings-page").then(({ SettingsPage }) => ({ default: SettingsPage })),
);

/**
 * Routes the desktop application while preserving chat state between pages.
 *
 * @returns The active desktop route.
 */
export function App() {
  const location = useLocation();
  const navigate = useNavigate();
  // 聊天资源仅在首页激活；视频工作台独立加载项目数据，不依赖聊天模型等查询。
  const workspace = useSessionWorkspace(
    !location.pathname.startsWith("/settings") && !location.pathname.startsWith("/video-projects"),
  );

  useEffect(() => {
    let disposed = false;
    let stopListening: (() => void) | undefined;

    void listen(CHECK_FOR_UPDATES_EVENT, () => {
      void checkForAppUpdate();
      navigate("/settings/about", { replace: location.pathname === "/settings/about" });
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stopListening = unlisten;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      stopListening?.();
    };
  }, [location.pathname, navigate]);

  return (
    <AppNavigationProvider>
      <div
        className="desktop-shell relative h-full min-h-[600px] min-w-[800px]"
        data-macos-overlay={usesMacOsTitleBarOverlay ? "" : undefined}
      >
        <TitlebarNavigation />
        <BackendLogNotice />
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path="/" element={<ChatPage workspace={workspace} />} />
            <Route path="/video-projects/:projectId/*" element={<VideoProjectPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/models" element={<ModelSettingsPage />} />
            <Route
              path="/settings/default-models"
              element={<Navigate to="/settings/models" replace />}
            />
            <Route
              path="/settings/long-sessions"
              element={<Navigate to="/settings/models" replace />}
            />
            <Route path="/settings/agents" element={<AgentSettingsPage />} />
            <Route path="/settings/language" element={<LanguageSettingsPage />} />
            <Route path="/settings/personalization" element={<PersonalizationSettingsPage />} />
            <Route path="/settings/mcp" element={<McpSettingsPage />} />
            <Route path="/settings/permissions" element={<PermissionSettingsPage />} />
            <Route path="/settings/archived" element={<ArchivedSettingsPage />} />
            <Route path="/settings/about" element={<AboutSettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </div>
    </AppNavigationProvider>
  );
}

/** 页面模块首次加载时显示通用状态，适用于聊天、设置和视频路由。 */
function PageFallback() {
  useLocaleStore((state) => state.locale);
  return (
    <div className="flex h-full min-h-[600px] min-w-[800px] items-center justify-center bg-background text-muted-foreground">
      <LoaderCircle className="size-5 animate-spin" role="status" aria-label={t("加载页面")} />
    </div>
  );
}

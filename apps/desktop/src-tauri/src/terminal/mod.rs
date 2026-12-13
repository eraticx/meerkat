//! 本地用户终端的 IPC 边界。仅主 WebView 当前页面能访问，和 Agent 工具、Backend 连接相互独立。
mod process;
mod session;

use portable_pty::PtySize;
use session::Session;
use std::{
    collections::HashMap,
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, webview::PageLoadEvent, Manager, State, Webview};
use uuid::Uuid;

const MAX_TERMINALS: usize = 32;
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
struct Registry {
    trusted_page: bool,
    shutting_down: bool,
    sessions: HashMap<String, Arc<Session>>,
}

/// 运行名额从准备启动起计算，直到子进程退出且末尾输出已发送才释放。
#[derive(Clone, Default)]
pub(crate) struct TerminalManager {
    registry: Arc<Mutex<Registry>>,
    changed: Arc<Condvar>,
}

impl TerminalManager {
    fn session(&self, view: &Webview, id: &str) -> Result<Arc<Session>> {
        let registry = self.registry.lock().unwrap();
        if view.label() != "main" || !registry.trusted_page || registry.shutting_down {
            return Err("unavailable");
        }
        registry.sessions.get(id).cloned().ok_or("closed")
    }

    fn remove(&self, id: &str) {
        self.registry.lock().unwrap().sessions.remove(id);
        self.changed.notify_all();
    }

    /// 文档重载或主窗口销毁时立即停止旧终端，保留登记直至完成清理。普通路由切换不触发。
    pub(crate) fn reset_page(&self, trusted: bool) {
        let mut registry = self.registry.lock().unwrap();
        registry.trusted_page = trusted;
        for session in registry.sessions.values() {
            session.stop();
        }
    }

    /// 关闭创建入口并唤醒所有终端。首次请求且仍有进程时返回 true，供应用统一协调退出。
    pub(crate) fn request_shutdown(&self) -> bool {
        let mut registry = self.registry.lock().unwrap();
        if registry.shutting_down {
            return false;
        }
        registry.shutting_down = true;
        for session in registry.sessions.values() {
            session.stop();
        }
        !registry.sessions.is_empty()
    }

    /// 仅在退出或安装更新前限时等待，不要求仍有 WebView 消费输出。
    pub(crate) fn finish_shutdown(&self) {
        let _result = self.changed.wait_timeout_while(
            self.registry.lock().unwrap(),
            CLOSE_TIMEOUT,
            |registry| !registry.sessions.is_empty(),
        );
    }
}

/// Tauri 的远程来源限制之外再校验主文档来源。开发服务器仅在开发构建中有效。
pub(crate) fn page_load(view: &Webview, payload: &tauri::webview::PageLoadPayload<'_>) {
    if view.label() != "main" || !matches!(payload.event(), PageLoadEvent::Started) {
        return;
    }
    let url = payload.url();
    let local = if cfg!(windows) {
        url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none()
    } else {
        url.scheme() == "tauri" && url.host_str() == Some("localhost")
    };
    let dev = tauri::is_dev()
        && view
            .config()
            .build
            .dev_url
            .as_ref()
            .is_some_and(|base| base.origin() == url.origin());
    view.state::<TerminalManager>().reset_page(local || dev);
}

fn size(cols: u16, rows: u16) -> Result<PtySize> {
    if !(2..=1000).contains(&cols) || !(1..=500).contains(&rows) {
        return Err("size");
    }
    Ok(PtySize {
        cols,
        rows,
        pixel_height: 0,
        pixel_width: 0,
    })
}

/// 预留名额并异步启动系统 Shell。返回随机终端 ID，启动结果、数据和退出状态共用有序通道。
#[tauri::command]
pub(crate) fn terminal_create(
    view: Webview,
    manager: State<'_, TerminalManager>,
    directory: String,
    cols: u16,
    rows: u16,
    output: Channel,
) -> Result<String> {
    let size = size(cols, rows)?;
    let id = Uuid::new_v4().to_string();
    let session = Arc::new(Session::default());
    {
        let mut registry = manager.registry.lock().unwrap();
        if view.label() != "main" || !registry.trusted_page || registry.shutting_down {
            return Err("unavailable");
        }
        if registry.sessions.len() >= MAX_TERMINALS {
            return Err("limit");
        }
        registry.sessions.insert(id.clone(), session.clone());
    }
    let owner = manager.inner().clone();
    let key = id.clone();
    std::thread::Builder::new()
        .name("terminal".into())
        .spawn(move || {
            let result = session.run(directory, size, &output, &key);
            owner.remove(&key);
            let message = match result {
                Ok(code) => serde_json::json!({"exitCode": code}),
                Err(error) => serde_json::json!({"error": error}),
            };
            let _ = output.send(tauri::ipc::InvokeResponseBody::Json(message.to_string()));
        })
        .map_err(|_| {
            manager.remove(&id);
            "start"
        })?;
    Ok(id)
}

/// 每次只接收一块有限的用户输入。调用方等待写完再发送下一块，管道阻塞时不占用 UI 线程。
#[tauri::command]
pub(crate) async fn terminal_write(
    view: Webview,
    manager: State<'_, TerminalManager>,
    id: String,
    data: Vec<u8>,
) -> Result<()> {
    if data.is_empty() || data.len() > 16 * 1024 {
        return Err("input");
    }
    let session = manager.session(&view, &id)?;
    tauri::async_runtime::spawn_blocking(move || session.write(&data))
        .await
        .map_err(|_| "io")?
}

/// 对存活的终端应用已测量的字符尺寸。无效尺寸或失效的终端会返回错误。
#[tauri::command]
pub(crate) async fn terminal_resize(
    view: Webview,
    manager: State<'_, TerminalManager>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<()> {
    let size = size(cols, rows)?;
    let session = manager.session(&view, &id)?;
    tauri::async_runtime::spawn_blocking(move || session.resize(size))
        .await
        .map_err(|_| "io")?
}

/// 按 xterm 已解析的字节和包数量归还额度，拒绝超过在途数据的确认。
#[tauri::command]
pub(crate) fn terminal_ack(
    view: Webview,
    manager: State<'_, TerminalManager>,
    id: String,
    bytes: usize,
    packets: usize,
) -> Result<()> {
    manager.session(&view, &id)?.acknowledge(bytes, packets)
}

/// 主动关闭单个终端。等到资源释放才允许调用方继续移除目录，已退出时幂等成功。
#[tauri::command]
pub(crate) async fn terminal_close(
    view: Webview,
    manager: State<'_, TerminalManager>,
    id: String,
) -> Result<()> {
    match manager.session(&view, &id) {
        Ok(session) => session.stop(),
        Err("closed") => return Ok(()),
        Err(error) => return Err(error),
    }
    let manager = manager.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (registry, _) = manager
            .changed
            .wait_timeout_while(
                manager.registry.lock().unwrap(),
                CLOSE_TIMEOUT,
                |registry| registry.sessions.contains_key(&id),
            )
            .unwrap();
        if registry.sessions.contains_key(&id) {
            Err("timeout")
        } else {
            Ok(())
        }
    })
    .await
    .map_err(|_| "io")?
}

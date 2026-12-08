#[cfg(not(any(debug_assertions, feature = "external-backend")))]
use std::{
    path::PathBuf,
    sync::{Condvar, Mutex},
    time::{Duration, Instant},
};

use crate::backend_log::BackendLogStatus;
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
use crate::backend_log::{BackendLogNotice, STATUS_EVENT};
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
use serde::Deserialize;
use serde::Serialize;
use tauri::{AppHandle, State};
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
use tauri::{Emitter, Manager};
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
use uuid::Uuid;

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
const BACKEND_READY_PREFIX: &str = "MEERKAT_BACKEND_READY ";
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
const BACKEND_START_TIMEOUT: Duration = Duration::from_secs(20);
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
const BACKEND_STOP_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendConnection {
    url: String,
    token: String,
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
#[derive(Default)]
enum BackendStatus {
    #[default]
    Starting,
    Ready(BackendConnection),
    Failed(String),
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
#[derive(Default)]
struct BackendProcessState {
    status: BackendStatus,
    child: Option<CommandChild>,
    generation: u64,
    shutdown_started: bool,
    startup_diagnostic: Option<String>,
    log_status: Option<BackendLogStatus>,
    stopping_for_restart: bool,
    terminated: bool,
}

/** Coordinates the packaged Backend process and exposes its authenticated loopback connection. */
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
#[derive(Default)]
pub(crate) struct BackendManager {
    state: Mutex<BackendProcessState>,
    changed: Condvar,
}

#[cfg(any(debug_assertions, feature = "external-backend"))]
#[derive(Default)]
pub(crate) struct BackendManager;

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
impl BackendManager {
    fn begin_start(&self) -> Result<u64, &'static str> {
        let mut state = self.state.lock().expect("Backend state poisoned");
        if state.shutdown_started {
            return Err("应用正在退出，无法重新启动 Meerkat Backend。");
        }
        state.generation = state.generation.wrapping_add(1);
        state.status = BackendStatus::Starting;
        state.startup_diagnostic = None;
        state.log_status = None;
        state.stopping_for_restart = false;
        state.terminated = false;
        self.changed.notify_all();
        Ok(state.generation)
    }

    fn set_child(&self, generation: u64, child: CommandChild) {
        let mut state = self.state.lock().expect("Backend state poisoned");
        if state.generation == generation && !state.shutdown_started && !state.terminated {
            state.child = Some(child);
            return;
        }
        drop(state);
        let _ = child.kill();
    }

    fn set_ready(&self, generation: u64, connection: BackendConnection) {
        let mut state = self.state.lock().expect("Backend state poisoned");
        if state.generation == generation
            && !state.shutdown_started
            && !state.terminated
            && matches!(&state.status, BackendStatus::Starting)
        {
            state.status = BackendStatus::Ready(connection);
            self.changed.notify_all();
        }
    }

    fn set_failed(&self, generation: u64, message: &str) {
        let mut state = self.state.lock().expect("Backend state poisoned");
        if state.generation == generation && !state.shutdown_started {
            state.status = BackendStatus::Failed(message.to_owned());
            self.changed.notify_all();
        }
    }

    /// Retains the current sidecar's startup summary, preferring its terminal failure.
    fn record_startup_diagnostic(&self, generation: u64, diagnostic: &str) {
        let mut state = self.state.lock().expect("Backend state poisoned");
        if state.generation != generation
            || state.shutdown_started
            || !matches!(&state.status, BackendStatus::Starting)
        {
            return;
        }
        let current_is_startup_failure = state
            .startup_diagnostic
            .as_deref()
            .is_some_and(|value| value.contains("Backend startup failed"));
        if state.startup_diagnostic.is_none()
            || (!current_is_startup_failure && diagnostic.contains("Backend startup failed"))
        {
            state.startup_diagnostic = Some(diagnostic.to_owned());
        }
    }

    fn record_log_notice(&self, generation: u64, line: &[u8]) -> bool {
        let mut state = self.state.lock().expect("Backend state poisoned");
        state.generation == generation
            && !state.terminated
            && !state.stopping_for_restart
            && BackendLogNotice::apply(line, &mut state.log_status)
    }

    fn set_terminated(&self, generation: u64) -> bool {
        let mut state = self.state.lock().expect("Backend state poisoned");
        if state.generation != generation {
            return false;
        }
        state.child = None;
        state.terminated = true;
        let unexpected = !state.shutdown_started && !state.stopping_for_restart;
        if unexpected && !matches!(&state.status, BackendStatus::Failed(_)) {
            state.status = BackendStatus::Failed(backend_failure_message(
                "Meerkat Backend 已意外退出。",
                state.startup_diagnostic.as_deref(),
            ));
        }
        self.changed.notify_all();
        unexpected
    }

    fn stop_for_restart(&self) -> Result<(), String> {
        let (generation, child) = {
            let mut state = self.state.lock().expect("Backend state poisoned");
            if state.shutdown_started {
                return Err("应用正在退出，无法重新启动 Meerkat Backend。".to_owned());
            }
            state.stopping_for_restart = state.child.is_some();
            (state.generation, state.child.take())
        };
        let Some(child) = child else {
            return Ok(());
        };

        child
            .kill()
            .map_err(|_| "无法停止旧的 Meerkat Backend。".to_owned())?;

        let deadline = Instant::now() + BACKEND_STOP_TIMEOUT;
        let mut state = self.state.lock().expect("Backend state poisoned");
        while state.generation == generation && !state.terminated {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let (next_state, result) = self
                .changed
                .wait_timeout(state, remaining)
                .expect("Backend state poisoned");
            state = next_state;
            if result.timed_out() {
                break;
            }
        }
        if state.generation == generation && !state.terminated {
            return Err("等待旧的 Meerkat Backend 退出超时。".to_owned());
        }
        Ok(())
    }

    fn wait_for_connection(&self) -> Result<BackendConnection, String> {
        let deadline = Instant::now() + BACKEND_START_TIMEOUT;
        let mut state = self.state.lock().expect("Backend state poisoned");
        loop {
            match &state.status {
                BackendStatus::Ready(connection) => return Ok(connection.clone()),
                BackendStatus::Failed(message) => return Err(message.clone()),
                BackendStatus::Starting => {}
            }

            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(backend_failure_message(
                    "等待 Meerkat Backend 启动超时。",
                    state.startup_diagnostic.as_deref(),
                ));
            }
            let (next_state, result) = self
                .changed
                .wait_timeout(state, remaining)
                .expect("Backend state poisoned");
            state = next_state;
            if result.timed_out() {
                return Err(backend_failure_message(
                    "等待 Meerkat Backend 启动超时。",
                    state.startup_diagnostic.as_deref(),
                ));
            }
        }
    }

    fn request_shutdown(&self) -> bool {
        let mut state = self.state.lock().expect("Backend state poisoned");
        if state.shutdown_started || state.child.is_none() {
            return false;
        }
        state.shutdown_started = true;
        if let Some(child) = state.child.as_mut() {
            let _ = child.write(b"shutdown\n");
        }
        true
    }

    fn finish_shutdown(&self) {
        let deadline = Instant::now() + BACKEND_STOP_TIMEOUT;
        let mut state = self.state.lock().expect("Backend state poisoned");
        while !state.terminated {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let (next_state, result) = self
                .changed
                .wait_timeout(state, remaining)
                .expect("Backend state poisoned");
            state = next_state;
            if result.timed_out() {
                break;
            }
        }
        if !state.terminated {
            if let Some(child) = state.child.take() {
                let _ = child.kill();
            }
            state.terminated = true;
        }
    }
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
#[derive(Deserialize)]
struct BackendReadyMessage {
    port: u16,
}

/**
 * Returns the active Backend connection after the packaged process reports readiness.
 *
 * @param manager - Application-owned Backend lifecycle state.
 * @return The loopback URL and ephemeral bearer token used by the desktop API client.
 */
#[tauri::command]
pub fn backend_connection(manager: State<'_, BackendManager>) -> Result<BackendConnection, String> {
    #[cfg(any(debug_assertions, feature = "external-backend"))]
    {
        let _ = manager;
        return Ok(BackendConnection {
            url: "http://127.0.0.1:16767".to_owned(),
            token: String::new(),
        });
    }

    #[cfg(not(any(debug_assertions, feature = "external-backend")))]
    manager.wait_for_connection()
}

/// Returns the current sidecar log status even if its first notice preceded the webview listener.
#[tauri::command]
pub(crate) fn backend_log_status(manager: State<'_, BackendManager>) -> Option<BackendLogStatus> {
    #[cfg(any(debug_assertions, feature = "external-backend"))]
    {
        let _ = manager;
        None
    }
    #[cfg(not(any(debug_assertions, feature = "external-backend")))]
    manager
        .state
        .lock()
        .expect("Backend state poisoned")
        .log_status
        .clone()
}

/**
 * Restarts the packaged Backend and returns the replacement authenticated connection.
 *
 * @param app - Current application handle used to resolve and spawn the packaged sidecar.
 * @param manager - Application-owned Backend lifecycle state.
 * @return The new loopback URL and ephemeral bearer token after readiness is reported.
 */
#[tauri::command]
pub fn restart_backend(
    app: AppHandle,
    manager: State<'_, BackendManager>,
) -> Result<BackendConnection, String> {
    #[cfg(any(debug_assertions, feature = "external-backend"))]
    {
        let _ = app;
        let _ = manager;
        return Ok(BackendConnection {
            url: "http://127.0.0.1:16767".to_owned(),
            token: String::new(),
        });
    }

    #[cfg(not(any(debug_assertions, feature = "external-backend")))]
    {
        manager.stop_for_restart()?;
        start_backend(&app, &manager)?;
        manager.wait_for_connection()
    }
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
pub(crate) fn start(app: &tauri::App) {
    let manager = app.state::<BackendManager>();
    if let Err(message) = start_backend(app.handle(), &manager) {
        eprintln!("[meerkat] {message}");
    }
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
fn start_backend(app: &AppHandle, manager: &BackendManager) -> Result<(), String> {
    let generation = manager.begin_start().map_err(str::to_owned)?;
    let _ = app.emit(STATUS_EVENT, ());
    if let Err(message) = spawn_backend(app, manager, generation) {
        manager.set_failed(generation, message);
        return Err(message.to_owned());
    }
    Ok(())
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
fn spawn_backend(
    app: &AppHandle,
    manager: &BackendManager,
    generation: u64,
) -> Result<(), &'static str> {
    let resource_directory = app
        .path()
        .resource_dir()
        .map(normalize_process_path)
        .map_err(|_| "无法定位 Meerkat Backend 资源。")?;
    let backend_directory = resource_directory.join("backend");
    let entry_path = backend_directory.join("dist").join("main.js");
    let migrations_directory = backend_directory.join("drizzle");
    let sqlite_binding_path = backend_directory.join("better_sqlite3.node");
    let ripgrep_path =
        backend_directory
            .join("tools")
            .join(if cfg!(windows) { "rg.exe" } else { "rg" });
    if !entry_path.is_file() || !migrations_directory.is_dir() || !sqlite_binding_path.is_file() {
        return Err("Meerkat Backend 资源不完整，请重新安装应用。");
    }
    if !ripgrep_path.is_file() {
        return Err("Meerkat 内置 ripgrep 资源不完整，请重新安装应用。");
    }

    let token = Uuid::new_v4().simple().to_string();
    let (receiver, child) = app
        .shell()
        .sidecar("node")
        .map_err(|_| "无法定位内置 Node.js 运行时。")?
        .arg(entry_path)
        .current_dir(backend_directory)
        .env("MEERKAT_ENV", "production")
        .env("MEERKAT_MANAGED_SIDECAR", "1")
        .env("MEERKAT_BACKEND_PORT", "16769")
        .env("MEERKAT_MIGRATIONS_DIRECTORY", migrations_directory)
        .env("MEERKAT_SQLITE_BINDING", sqlite_binding_path)
        .env("MEERKAT_RG_PATH", ripgrep_path)
        .env("MEERKAT_SESSION_TOKEN", &token)
        .env("MEERKAT_PARENT_PID", std::process::id().to_string())
        .spawn()
        .map_err(|_| "无法启动 Meerkat Backend。")?;

    manager.set_child(generation, child);
    tauri::async_runtime::spawn(read_backend_events(
        app.clone(),
        receiver,
        token,
        generation,
    ));
    Ok(())
}

/** Removes Windows' extended-path prefix before passing paths to Node.js. */
#[cfg(not(any(debug_assertions, feature = "external-backend")))]
fn normalize_process_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        if let Some(unc_path) = value.strip_prefix("\\\\?\\UNC\\") {
            return PathBuf::from(format!("\\\\{unc_path}"));
        }
        if let Some(dos_path) = value.strip_prefix("\\\\?\\") {
            return PathBuf::from(dos_path);
        }
    }
    path
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
async fn read_backend_events(
    app: AppHandle,
    mut receiver: tauri::async_runtime::Receiver<CommandEvent>,
    token: String,
    generation: u64,
) {
    while let Some(event) = receiver.recv().await {
        match event {
            CommandEvent::Stdout(line) => {
                if let Some(port) = parse_ready_port(&line) {
                    app.state::<BackendManager>().set_ready(
                        generation,
                        BackendConnection {
                            url: format!("http://127.0.0.1:{port}"),
                            token: token.clone(),
                        },
                    );
                }
            }
            CommandEvent::Stderr(line) => {
                let manager = app.state::<BackendManager>();
                if BackendLogNotice::marked(&line) {
                    if manager.record_log_notice(generation, &line) {
                        let _ = app.emit(STATUS_EVENT, ());
                    }
                } else if let Some(diagnostic) = BackendLogNotice::startup_diagnostic(&line) {
                    manager.record_startup_diagnostic(generation, diagnostic);
                }
            }
            CommandEvent::Error(_) => app
                .state::<BackendManager>()
                .record_startup_diagnostic(generation, "Backend 侧车事件读取失败。"),
            CommandEvent::Terminated(payload) => {
                if app.state::<BackendManager>().set_terminated(generation) {
                    eprintln!(
                        "[meerkat] Backend 意外退出: code={:?} signal={:?}",
                        payload.code, payload.signal
                    );
                }
                return;
            }
            _ => {}
        }
    }
    if app.state::<BackendManager>().set_terminated(generation) {
        eprintln!("[meerkat] Backend sidecar 事件流意外结束");
    }
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
fn parse_ready_port(line: &[u8]) -> Option<u16> {
    let line = std::str::from_utf8(line).ok()?.trim();
    let payload = line.strip_prefix(BACKEND_READY_PREFIX)?;
    let message: BackendReadyMessage = serde_json::from_str(payload).ok()?;
    (message.port > 0).then_some(message.port)
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
fn backend_failure_message(message: &str, diagnostic: Option<&str>) -> String {
    match diagnostic {
        Some(diagnostic) => format!("{message} {diagnostic}"),
        None => message.to_owned(),
    }
}

/** Requests and waits for the packaged Backend to stop before the Windows installer exits the app. */
pub(crate) fn shutdown_before_update(app: &AppHandle) {
    #[cfg(not(any(debug_assertions, feature = "external-backend")))]
    {
        let manager = app.state::<BackendManager>();
        if manager.request_shutdown() {
            manager.finish_shutdown();
        }
    }
    #[cfg(any(debug_assertions, feature = "external-backend"))]
    let _ = app;
}

#[cfg(not(any(debug_assertions, feature = "external-backend")))]
pub(crate) fn handle_exit_requested(
    app: &AppHandle,
    api: &tauri::ExitRequestApi,
    exit_code: Option<i32>,
) {
    let manager = app.state::<BackendManager>();
    if !manager.request_shutdown() {
        return;
    }
    if exit_code == Some(tauri::RESTART_EXIT_CODE) {
        manager.finish_shutdown();
        return;
    }

    api.prevent_exit();
    let app = app.clone();
    std::thread::spawn(move || {
        app.state::<BackendManager>().finish_shutdown();
        app.exit(exit_code.unwrap_or_default());
    });
}

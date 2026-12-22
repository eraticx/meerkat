mod backend;
mod backend_log;
mod image_export;
mod mcp_vault;
mod notification;
mod terminal;
#[cfg(desktop)]
mod tray;
mod updater;
mod video_export;

#[cfg(target_os = "macos")]
use tauri::Emitter;
use tauri::Manager;

#[cfg(target_os = "macos")]
const CHECK_FOR_UPDATES_MENU_ID: &str = "check-for-updates";
#[cfg(target_os = "macos")]
const CHECK_FOR_UPDATES_EVENT: &str = "meerkat://check-for-updates";

/// Restores and focuses the existing main window, ignoring unavailable windows
/// and native activation failures so reopening remains a best-effort action.
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Opens a validated HTTP(S) URL in the system browser. Rejects other schemes and reports launch errors.
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let url = tauri::Url::parse(&url).map_err(|_| "Invalid web URL".to_owned())?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return Err("Only HTTP and HTTPS URLs are supported".to_owned());
    }
    open::that_detached(url.as_str()).map_err(|_| "Could not open the system browser".to_owned())
}

/// Starts the native Tauri shell and its packaged Backend lifecycle.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(
            |app, _arguments, _directory| show_main_window(app),
        ))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(|app| {
            let menu = tauri::menu::Menu::default(app)?;
            let check_for_updates =
                tauri::menu::MenuItemBuilder::with_id(CHECK_FOR_UPDATES_MENU_ID, "检查更新…")
                    .build(app)?;
            if let Some(app_menu) = menu
                .items()?
                .into_iter()
                .next()
                .and_then(|item| item.as_submenu().cloned())
            {
                app_menu.insert(&check_for_updates, 1)?;
            }
            Ok(menu)
        })
        .on_menu_event(|app, event| {
            if event.id() == CHECK_FOR_UPDATES_MENU_ID {
                show_main_window(app);
                let _ = app.emit(CHECK_FOR_UPDATES_EVENT, ());
            }
        });

    let builder = builder
        .manage(backend::BackendManager::default())
        .manage(updater::UpdateManager::default())
        .manage(terminal::TerminalManager::default())
        .on_page_load(terminal::page_load)
        .invoke_handler(tauri::generate_handler![
            backend::backend_connection,
            backend::backend_log_status,
            backend::restart_backend,
            notification::send_system_notification,
            terminal::terminal_create,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_ack,
            terminal::terminal_close,
            image_export::save_generated_image,
            video_export::save_generated_video,
            open_external_url,
            updater::check_update,
            updater::download_update,
            updater::cancel_update_download,
            updater::install_update,
            updater::open_update_release
        ])
        .setup(|app| {
            #[cfg(desktop)]
            if tray::setup(app).is_err() {
                eprintln!("[meerkat] 托盘初始化失败，关闭窗口时将退出应用");
            }
            #[cfg(not(any(debug_assertions, feature = "external-backend")))]
            backend::start(app);
            #[cfg(any(debug_assertions, feature = "external-backend"))]
            if app.config().identifier == "com.eraticx.meerkat.dev" {
                if let Some(vault) = mcp_vault::McpVaultBridge::start_development() {
                    app.manage(vault);
                }
            }
            Ok(())
        });

    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        tray::handle_window_event(window, event);
        if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
            window
                .state::<terminal::TerminalManager>()
                .reset_page(false);
        }
    });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = &_event {
            show_main_window(_app);
        }
        if let tauri::RunEvent::ExitRequested { api, code, .. } = &_event {
            handle_exit_requested(_app, api, *code);
        }
    });
}

/// 统一协调终端与正式版 Sidecar 的退出。二次退出不再拦截，重启时同步限时收尾。
fn handle_exit_requested(app: &tauri::AppHandle, api: &tauri::ExitRequestApi, code: Option<i32>) {
    let terminals = app.state::<terminal::TerminalManager>().request_shutdown();
    #[cfg(not(any(debug_assertions, feature = "external-backend")))]
    let backend = app.state::<backend::BackendManager>().request_shutdown();
    #[cfg(any(debug_assertions, feature = "external-backend"))]
    let backend = false;
    if !terminals && !backend {
        return;
    }
    let app = app.clone();
    let restart = code == Some(tauri::RESTART_EXIT_CODE);
    let finish = move || {
        if terminals {
            app.state::<terminal::TerminalManager>().finish_shutdown();
        }
        #[cfg(not(any(debug_assertions, feature = "external-backend")))]
        if backend {
            app.state::<backend::BackendManager>().finish_shutdown();
        }
        if !restart {
            app.exit(code.unwrap_or_default());
        }
    };
    if restart {
        finish();
    } else {
        api.prevent_exit();
        std::thread::spawn(finish);
    }
}

#[cfg(target_os = "windows")]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{
    menu::{Menu, MenuItemBuilder, PredefinedMenuItem},
    tray::TrayIconBuilder,
    App, Manager, Window, WindowEvent,
};

const TRAY_ID: &str = "main-tray";
const OPEN_MENU_ID: &str = "tray-open";
const QUIT_MENU_ID: &str = "tray-quit";

/// Registers the tray and its menu, returning native setup errors to the caller.
///
/// Windows uses a left click to restore the window; macOS and Linux use the menu.
/// The application retains the tray resource until exit.
pub(crate) fn setup(app: &App) -> tauri::Result<()> {
    let open = MenuItemBuilder::with_id(OPEN_MENU_ID, "打开 Meerkat").build(app)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItemBuilder::with_id(QUIT_MENU_ID, "退出 Meerkat").build(app)?;
    let menu = Menu::with_items(app, &[&open, &separator, &quit])?;
    // macOS tints the alpha mask; other desktops retain the icon's colors.
    let icon = if cfg!(target_os = "macos") {
        tauri::include_image!("icons/tray-template.png")
    } else {
        tauri::include_image!("icons/tray-color.png")
    };
    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .icon_as_template(cfg!(target_os = "macos"))
        .tooltip("Meerkat")
        .menu(&menu)
        .show_menu_on_left_click(!cfg!(target_os = "windows"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            OPEN_MENU_ID => super::show_main_window(app),
            QUIT_MENU_ID => app.exit(0),
            _ => {}
        });

    #[cfg(target_os = "windows")]
    let builder = builder.on_tray_icon_event(|tray, event| {
        if matches!(
            event,
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
        ) {
            super::show_main_window(tray.app_handle());
        }
    });

    builder.build(app)?;
    Ok(())
}

/// Hides the main window on close only while a tray is registered.
///
/// Missing trays and hide failures preserve normal closing, so the user is not
/// left with an application that has no usable window or tray entry point.
pub(crate) fn handle_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main"
            && window.app_handle().tray_by_id(TRAY_ID).is_some()
            && window.hide().is_ok()
        {
            api.prevent_close();
        }
    }
}

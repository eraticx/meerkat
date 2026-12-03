use tauri::{AppHandle, Runtime};
use tauri_plugin_notification::NotificationExt;

/// Sends one native desktop notification through the Tauri notification backend.
///
/// The command returns after the native plugin schedules delivery. Setup errors are returned to the
/// caller, which intentionally treats notifications as best effort.
#[tauri::command]
pub(crate) fn send_system_notification<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    body: String,
) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|error| error.to_string())
}

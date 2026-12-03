use std::time::Duration;

use serde::Serialize;
use tauri::{Manager, ResourceId, Runtime, Webview};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateMetadata {
    rid: ResourceId,
    current_version: String,
    version: String,
    date: Option<String>,
    body: Option<String>,
    raw_json: serde_json::Value,
}

/// Checks the packaged stable endpoint and registers any update for plugin-managed installation.
///
/// The optional timeout limits the endpoint request. Returns `None` when the installed version is
/// current, or an error when the stable updater is unconfigured or the request fails.
#[tauri::command]
pub(crate) async fn check_update<R: Runtime>(
    webview: Webview<R>,
    timeout: Option<u64>,
) -> Result<Option<UpdateMetadata>, String> {
    let mut builder = webview.updater_builder();
    if let Some(timeout) = timeout {
        builder = builder.timeout(Duration::from_millis(timeout));
    }

    let updater = builder
        .build()
        .map_err(|_| "稳定版更新尚未配置。".to_owned())?;
    let Some(update) = updater.check().await.map_err(|error| error.to_string())? else {
        return Ok(None);
    };

    Ok(Some(register_update(&webview, update)))
}

fn register_update<R: Runtime>(webview: &Webview<R>, update: Update) -> UpdateMetadata {
    let current_version = update.current_version.clone();
    let version = update.version.clone();
    let date = update.date.as_ref().map(ToString::to_string);
    let body = update.body.clone();
    let raw_json = update.raw_json.clone();
    let rid = webview.resources_table().add(update);

    UpdateMetadata {
        rid,
        current_version,
        version,
        date,
        body,
        raw_json,
    }
}

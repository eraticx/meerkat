use std::{sync::Mutex, time::Duration};

use crate::backend;
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/eraticx/meerkat/releases/latest";
const RELEASE_TAG_URL: &str = "https://github.com/eraticx/meerkat/releases/tag";
const UPDATE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(900);
const UPDATER_PUBLIC_KEY: Option<&str> = option_env!("TAURI_UPDATER_PUBLIC_KEY");

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
}

struct DownloadedUpdate {
    tag: String,
    update: Update,
    bytes: Vec<u8>,
}

/** Keeps the signed update bytes in process memory until installation starts. */
#[derive(Default)]
pub(crate) struct UpdateManager {
    operation: tauri::async_runtime::Mutex<()>,
    candidate: Mutex<Option<String>>,
    downloaded: Mutex<Option<DownloadedUpdate>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateDownloadProgress {
    tag: String,
    downloaded: u64,
    total: Option<u64>,
}

/// Returns the latest stable GitHub tag only when it is newer than the packaged app version.
/// Unavailable releases, invalid tags and HTTP failures are reported as errors.
#[tauri::command]
pub(crate) async fn check_update(
    app: AppHandle,
    manager: State<'_, UpdateManager>,
) -> Result<Option<String>, String> {
    let _operation = manager.operation.lock().await;
    let release = fetch_latest_release()
        .await
        .map_err(|error| error.to_string())?;
    let version = parse_release_tag(&release.tag_name).map_err(|error| error.to_string())?;
    let is_newer =
        version.pre.is_empty() && version.cmp_precedence(&app.package_info().version).is_gt();
    let tag = is_newer.then_some(release.tag_name);
    let mut candidate = manager
        .candidate
        .lock()
        .map_err(|_| "更新状态不可用。".to_owned())?;
    if candidate.as_ref() != tag.as_ref() {
        *manager
            .downloaded
            .lock()
            .map_err(|_| "更新状态不可用。".to_owned())? = None;
    }
    *candidate = tag.clone();

    Ok(tag)
}

/// Downloads the update for the checked release and verifies it against the embedded public key.
#[tauri::command]
pub(crate) async fn download_update(
    app: AppHandle,
    manager: State<'_, UpdateManager>,
    tag: String,
    on_progress: Channel<UpdateDownloadProgress>,
) -> Result<(), String> {
    let _operation = manager.operation.lock().await;
    let is_candidate = manager
        .candidate
        .lock()
        .map_err(|_| "更新状态不可用。".to_owned())?
        .as_deref()
        == Some(tag.as_str());
    if !is_candidate {
        return Err("此更新已不再是当前候选，请重新检查更新。".to_owned());
    }
    if manager
        .downloaded
        .lock()
        .map_err(|_| "更新状态不可用。".to_owned())?
        .as_ref()
        .is_some_and(|downloaded| downloaded.tag == tag)
    {
        return Ok(());
    }

    let checked_version = parse_release_tag(&tag).map_err(|error| error.to_string())?;
    if !checked_version.pre.is_empty() {
        return Err("不支持安装预发布版本。".to_owned());
    }
    let updater = build_updater(&app, &tag)?;
    let update = updater
        .check()
        .await
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "此版本没有可用于当前系统的签名更新包。".to_owned())?;
    let announced_version =
        parse_release_tag(&update.version).map_err(|error| error.to_string())?;
    let checked_version = parse_release_tag(&tag).map_err(|error| error.to_string())?;
    if announced_version != checked_version || !announced_version.pre.is_empty() {
        return Err("签名更新包与检查到的版本不一致，请重新检查更新。".to_owned());
    }

    let mut downloaded = 0_u64;
    let bytes = update
        .download(
            |chunk_size, total| {
                downloaded = downloaded.saturating_add(chunk_size as u64);
                let _ = on_progress.send(UpdateDownloadProgress {
                    tag: tag.clone(),
                    downloaded,
                    total,
                });
            },
            || {},
        )
        .await
        .map_err(|error| error.to_string())?;

    *manager
        .downloaded
        .lock()
        .map_err(|_| "更新状态不可用。".to_owned())? =
        Some(DownloadedUpdate { tag, update, bytes });
    Ok(())
}

/// Installs only a previously downloaded and verified package, then restarts the desktop app.
#[tauri::command]
pub(crate) async fn install_update(
    _app: AppHandle,
    manager: State<'_, UpdateManager>,
    tag: String,
) -> Result<(), String> {
    let _operation = manager.operation.lock().await;
    let downloaded = {
        let mut pending = manager
            .downloaded
            .lock()
            .map_err(|_| "更新状态不可用。".to_owned())?;
        if !pending
            .as_ref()
            .is_some_and(|downloaded| downloaded.tag == tag)
        {
            return Err("尚无已验证的此版本更新包。".to_owned());
        }
        pending.take().expect("checked downloaded update")
    };

    if let Err(error) = downloaded.update.install(&downloaded.bytes) {
        *manager
            .downloaded
            .lock()
            .map_err(|_| "更新状态不可用。".to_owned())? = Some(downloaded);
        return Err(error.to_string());
    }

    #[cfg(not(target_os = "windows"))]
    _app.request_restart();

    Ok(())
}

/// Opens a validated SemVer release tag for this repository in the system browser.
#[tauri::command]
pub(crate) fn open_update_release(tag: String) -> Result<(), String> {
    parse_release_tag(&tag).map_err(|error| error.to_string())?;
    open::that_detached(format!("{RELEASE_TAG_URL}/{tag}")).map_err(|error| error.to_string())
}

fn build_updater(app: &AppHandle, tag: &str) -> Result<Updater, String> {
    let public_key = UPDATER_PUBLIC_KEY
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .ok_or_else(|| "应用尚未配置自动更新签名密钥。".to_owned())?;
    let backend_app = app.clone();
    let endpoint = reqwest::Url::parse(&format!(
        "https://github.com/eraticx/meerkat/releases/download/{tag}/latest.json"
    ))
    .map_err(|error| error.to_string())?;

    app.updater_builder()
        .pubkey(public_key)
        .endpoints(vec![endpoint])
        .map_err(|error| error.to_string())?
        .timeout(UPDATE_DOWNLOAD_TIMEOUT)
        .on_before_exit(move || backend::shutdown_before_update(&backend_app))
        .build()
        .map_err(|error| error.to_string())
}

async fn fetch_latest_release() -> reqwest::Result<GitHubRelease> {
    // Retain the previous updater's ring provider for native and cross-compiled packages.
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(10))
        .user_agent("Meerkat")
        .build()?
        .get(LATEST_RELEASE_API)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await
}

fn parse_release_tag(tag: &str) -> Result<Version, semver::Error> {
    Version::parse(tag.strip_prefix('v').unwrap_or(tag))
}

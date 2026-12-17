use std::{
    future::{poll_fn, Future},
    pin::pin,
    sync::Mutex,
    task::Poll,
    time::Duration,
};

use crate::backend;
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{
    async_runtime::{channel, Sender},
    ipc::Channel,
    AppHandle, Manager, State,
};
use tauri_plugin_updater::{DownloadedPackage, Error as UpdaterError, Update, Updater, UpdaterExt};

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
    package: DownloadedPackage,
}

struct ActiveDownload {
    id: u32,
    cancel: Sender<()>,
}

/// Owns the active download and the verified temporary package pending installation.
#[derive(Default)]
pub(crate) struct UpdateManager {
    operation: tauri::async_runtime::Mutex<()>,
    candidate: Mutex<Option<String>>,
    active_download: Mutex<Option<ActiveDownload>>,
    downloaded: Mutex<Option<DownloadedUpdate>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateDownloadProgress {
    tag: String,
    downloaded: u64,
    total: Option<u64>,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum UpdateDownloadErrorCode {
    NotConfigured,
    PackageUnavailable,
    VerificationFailed,
    DownloadFailed,
    Cancelled,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateDownloadError {
    code: UpdateDownloadErrorCode,
    message: String,
}

impl UpdateDownloadError {
    fn new(code: UpdateDownloadErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn state_unavailable() -> Self {
        Self::new(UpdateDownloadErrorCode::DownloadFailed, "更新状态不可用。")
    }

    fn cancelled() -> Self {
        Self::new(UpdateDownloadErrorCode::Cancelled, "已取消更新下载。")
    }

    fn from_updater_error(error: UpdaterError) -> Self {
        let code = match &error {
            UpdaterError::ReleaseNotFound
            | UpdaterError::TargetNotFound(_)
            | UpdaterError::TargetsNotFound(_)
            | UpdaterError::UnsupportedArch
            | UpdaterError::UnsupportedOs => UpdateDownloadErrorCode::PackageUnavailable,
            error if is_verification_error(error) => UpdateDownloadErrorCode::VerificationFailed,
            _ => UpdateDownloadErrorCode::DownloadFailed,
        };
        let message = match error {
            UpdaterError::Io(error) => format!("更新包临时文件操作失败（{}）。", error.kind()),
            UpdaterError::Reqwest(error) => error.without_url().to_string(),
            UpdaterError::SignatureUtf8(_) => "更新签名不是有效的 UTF-8 文本。".to_owned(),
            _ => error.to_string(),
        };
        Self::new(code, message)
    }
}

fn is_verification_error(error: &UpdaterError) -> bool {
    matches!(
        error,
        UpdaterError::Minisign(_)
            | UpdaterError::Base64(_)
            | UpdaterError::SignatureUtf8(_)
            | UpdaterError::MissingSignedVersion
            | UpdaterError::SignedVersionMismatch { .. }
    )
}

/// Reports whether the UI can retry installation or needs to download the package again.
#[derive(Serialize)]
#[serde(rename_all = "kebab-case", tag = "code", content = "message")]
pub(crate) enum UpdateInstallError {
    #[serde(rename = "download-failed")]
    DownloadRequired(&'static str),
    VerificationFailed(&'static str),
    InstallFailed(String),
}

/// Returns the latest stable GitHub tag only when it is newer than the packaged app version.
/// Unavailable releases, invalid tags and HTTP failures are reported as errors.
#[tauri::command]
pub(crate) async fn check_update(
    app: AppHandle,
    manager: State<'_, UpdateManager>,
) -> Result<Option<String>, String> {
    let _operation = manager.operation.lock().await;
    let release = fetch_latest_release().await.map_err(|error| {
        eprintln!("[meerkat] 检查更新失败: {error}");
        error.to_string()
    })?;
    let version = parse_release_tag(&release.tag_name).map_err(|error| {
        eprintln!("[meerkat] 解析最新版本标签失败: {error}");
        error.to_string()
    })?;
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

/// Streams the checked release to a temporary file and verifies it with the embedded public key.
///
/// Returns structured errors for cancellation, unavailable packages, and download or signature
/// failures. Only a successfully completed, verified download becomes available for installation.
#[tauri::command]
pub(crate) async fn download_update(
    app: AppHandle,
    manager: State<'_, UpdateManager>,
    tag: String,
    on_progress: Channel<UpdateDownloadProgress>,
) -> Result<(), UpdateDownloadError> {
    let _operation = manager.operation.lock().await;
    let is_candidate = manager
        .candidate
        .lock()
        .map_err(|_| UpdateDownloadError::state_unavailable())?
        .as_deref()
        == Some(tag.as_str());
    if !is_candidate {
        return Err(UpdateDownloadError::new(
            UpdateDownloadErrorCode::DownloadFailed,
            "此更新已不再是当前候选，请重新检查更新。",
        ));
    }
    if manager
        .downloaded
        .lock()
        .map_err(|_| UpdateDownloadError::state_unavailable())?
        .as_ref()
        .is_some_and(|downloaded| downloaded.tag == tag)
    {
        return Ok(());
    }

    let (cancel, mut cancellation) = channel(1);
    *manager
        .active_download
        .lock()
        .map_err(|_| UpdateDownloadError::state_unavailable())? = Some(ActiveDownload {
        id: on_progress.id(),
        cancel,
    });
    let result = {
        let mut download = pin!(fetch_update_package(&app, tag, on_progress));
        // Wake on cancellation even when the network is stalled. Dropping the future releases
        // the HTTP response and any temporary package file it holds.
        poll_fn(|cx| {
            if cancellation.poll_recv(cx).is_ready() {
                return Poll::Ready(Err(UpdateDownloadError::cancelled()));
            }
            download.as_mut().poll(cx)
        })
        .await
    };
    // This is the point at which completion wins over a subsequent cancellation request.
    if manager
        .active_download
        .lock()
        .map_err(|_| UpdateDownloadError::state_unavailable())?
        .take()
        .is_none()
    {
        return Err(UpdateDownloadError::cancelled());
    }
    let downloaded = result?;
    *manager
        .downloaded
        .lock()
        .map_err(|_| UpdateDownloadError::state_unavailable())? = Some(downloaded);
    Ok(())
}

/// Stops the download identified by its progress channel. If it has already ended, this is a no-op.
#[tauri::command]
pub(crate) fn cancel_update_download(
    manager: State<'_, UpdateManager>,
    download_id: u32,
) -> Result<(), UpdateDownloadError> {
    // This command must be able to abort the task while download_update holds the operation lock.
    if let Some(download) = manager
        .active_download
        .lock()
        .map_err(|_| UpdateDownloadError::state_unavailable())?
        .take_if(|download| download.id == download_id)
    {
        let _ = download.cancel.try_send(());
    }
    Ok(())
}

async fn fetch_update_package(
    app: &AppHandle,
    tag: String,
    on_progress: Channel<UpdateDownloadProgress>,
) -> Result<DownloadedUpdate, UpdateDownloadError> {
    // Let the UI enable cancellation before the manifest or package responds.
    let _ = on_progress.send(UpdateDownloadProgress {
        tag: tag.clone(),
        downloaded: 0,
        total: None,
    });

    let checked_version = parse_release_tag(&tag).map_err(|error| {
        UpdateDownloadError::new(UpdateDownloadErrorCode::DownloadFailed, error.to_string())
    })?;
    if !checked_version.pre.is_empty() {
        return Err(UpdateDownloadError::new(
            UpdateDownloadErrorCode::PackageUnavailable,
            "不支持安装预发布版本。",
        ));
    }
    let updater = build_updater(app, &tag).inspect_err(|error| {
        eprintln!(
            "[meerkat] 初始化自动更新器失败 ({tag}, {:?}): {}",
            error.code, error.message
        );
    })?;
    let update = updater
        .check()
        .await
        .map_err(|error| {
            let download_error = UpdateDownloadError::from_updater_error(error);
            eprintln!(
                "[meerkat] 获取更新清单失败 ({tag}, {:?}): {}",
                download_error.code, download_error.message
            );
            download_error
        })?
        .ok_or_else(|| {
            eprintln!("[meerkat] 目标版本未提供适用于当前系统的签名更新包 ({tag})");
            UpdateDownloadError::new(
                UpdateDownloadErrorCode::PackageUnavailable,
                "此版本没有可用于当前系统的签名更新包。",
            )
        })?;
    let announced_version = parse_release_tag(&update.version).map_err(|error| {
        UpdateDownloadError::new(
            UpdateDownloadErrorCode::VerificationFailed,
            error.to_string(),
        )
    })?;
    if announced_version != checked_version || !announced_version.pre.is_empty() {
        eprintln!("[meerkat] 更新清单版本与检查结果不一致 ({tag})");
        return Err(UpdateDownloadError::new(
            UpdateDownloadErrorCode::VerificationFailed,
            "签名更新包与检查到的版本不一致，请重新检查更新。",
        ));
    }

    let data_root = if cfg!(any(debug_assertions, feature = "external-backend")) {
        ".meerkat-dev"
    } else {
        ".meerkat"
    };
    let directory = app
        .path()
        .home_dir()
        .map_err(|_| {
            UpdateDownloadError::new(
                UpdateDownloadErrorCode::DownloadFailed,
                "无法定位更新临时目录。",
            )
        })?
        .join(data_root)
        .join("updates");

    let mut downloaded = 0_u64;
    let package = update
        .download_to_file(&directory, |chunk_size, total| {
            downloaded = downloaded.saturating_add(chunk_size as u64);
            let _ = on_progress.send(UpdateDownloadProgress {
                tag: tag.clone(),
                downloaded,
                total,
            });
        })
        .await
        .map_err(|error| {
            let download_error = UpdateDownloadError::from_updater_error(error);
            eprintln!(
                "[meerkat] 下载或验签更新包失败 ({tag}, {:?}): {}",
                download_error.code, download_error.message
            );
            download_error
        })?;

    Ok(DownloadedUpdate {
        tag,
        update,
        package,
    })
}

/// Re-verifies and installs the temporary file for `tag`, then restarts the desktop app.
/// Verification failures discard the file. Platform installation errors keep it for a retry.
#[tauri::command]
pub(crate) async fn install_update(
    app: AppHandle,
    manager: State<'_, UpdateManager>,
    tag: String,
) -> Result<(), UpdateInstallError> {
    let _operation = manager.operation.lock().await;
    let mut downloaded = {
        let mut pending = manager
            .downloaded
            .lock()
            .map_err(|_| UpdateInstallError::DownloadRequired("更新状态不可用。"))?;
        if !pending
            .as_ref()
            .is_some_and(|downloaded| downloaded.tag == tag)
        {
            return Err(UpdateInstallError::DownloadRequired(
                "尚无已验证的此版本更新包。",
            ));
        }
        pending.take().expect("checked downloaded update")
    };

    let (downloaded, install_result) = tauri::async_runtime::spawn_blocking(move || {
        let result = downloaded.update.install_from_file(&mut downloaded.package);
        (downloaded, result)
    })
    .await
    .map_err(|error| {
        eprintln!("[meerkat] 安装更新任务异常中止 ({tag}): {error}");
        UpdateInstallError::DownloadRequired("安装任务异常中止，请重新下载更新包。")
    })?;

    if let Err(error) = install_result {
        if is_verification_error(&error) {
            eprintln!("[meerkat] 安装前更新包验签失败 ({tag})");
            return Err(UpdateInstallError::VerificationFailed(
                "安装前更新包验签失败。",
            ));
        }

        eprintln!("[meerkat] 安装更新失败 ({tag})");
        *manager
            .downloaded
            .lock()
            .map_err(|_| UpdateInstallError::DownloadRequired("更新状态不可用。"))? =
            Some(downloaded);
        return Err(UpdateInstallError::InstallFailed(error.to_string()));
    }

    #[cfg(target_os = "macos")]
    match schedule_macos_relaunch(&app) {
        Ok(()) => {
            // 正常退出会先清理终端、Backend 和单实例锁，重开交给独立进程。
            app.exit(0);
            return Ok(());
        }
        Err(_) => eprintln!("[meerkat] 无法安排更新后重新打开应用，改用 Tauri 默认重启"),
    }
    #[cfg(not(target_os = "windows"))]
    app.request_restart();
    #[cfg(target_os = "windows")]
    let _ = app;

    Ok(())
}

/// 等当前进程退出后再打开原安装位置的 .app，避免 Tauri 的 open -n 另建 Dock 项。
/// 无法定位应用包或启动等待进程时返回错误，由调用方回退到默认重启。
#[cfg(target_os = "macos")]
fn schedule_macos_relaunch(app: &AppHandle) -> Result<(), UpdaterError> {
    use std::{
        os::unix::process::CommandExt,
        process::{Command, Stdio},
    };

    let env = app.env();
    let binary = tauri::process::current_binary(&env)?;
    let bundle = tauri_plugin_updater::extract_path_from_executable(&binary)?;
    if bundle.extension().is_none_or(|ext| ext != "app") {
        return Err(UpdaterError::FailedToDetermineExtractPath);
    }

    // 不能只去掉 -n，否则 open 可能唤醒正在退出的旧实例。路径和启动参数只作位置参数传入。
    const RELAUNCH: &str = r#"
while kill -0 "$1" 2>/dev/null; do /bin/sleep 0.1; done
bundle=$2
binary=$3
shift 3
/usr/bin/open -g "$bundle" --args "$@" || exec "$binary" "$@"
"#;
    let _relauncher = Command::new("/bin/sh")
        .args(["-c", RELAUNCH, "meerkat-relaunch"])
        .arg(std::process::id().to_string())
        .arg(bundle)
        .arg(binary)
        .args(env.args_os.iter().skip(1))
        .env_remove("ENV")
        .env_remove("BASH_ENV")
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    Ok(())
}

/// Opens a validated SemVer release tag for this repository in the system browser.
#[tauri::command]
pub(crate) fn open_update_release(tag: String) -> Result<(), String> {
    parse_release_tag(&tag).map_err(|error| error.to_string())?;
    open::that_detached(format!("{RELEASE_TAG_URL}/{tag}")).map_err(|error| error.to_string())
}

fn build_updater(app: &AppHandle, tag: &str) -> Result<Updater, UpdateDownloadError> {
    let public_key = UPDATER_PUBLIC_KEY
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .ok_or_else(|| {
            UpdateDownloadError::new(
                UpdateDownloadErrorCode::NotConfigured,
                "应用尚未配置自动更新签名密钥。",
            )
        })?;
    let backend_app = app.clone();
    let endpoint = reqwest::Url::parse(&format!(
        "https://github.com/eraticx/meerkat/releases/download/{tag}/latest.json"
    ))
    .map_err(|error| {
        UpdateDownloadError::new(UpdateDownloadErrorCode::DownloadFailed, error.to_string())
    })?;

    app.updater_builder()
        .pubkey(public_key)
        .endpoints(vec![endpoint])
        .map_err(UpdateDownloadError::from_updater_error)?
        .timeout(UPDATE_DOWNLOAD_TIMEOUT)
        .on_before_exit(move || {
            // 保留 Tauri updater 默认退出清理，避免 Windows 安装前遗留插件或托盘状态。
            let terminals = backend_app.state::<crate::terminal::TerminalManager>();
            terminals.request_shutdown();
            terminals.finish_shutdown();
            backend::shutdown_before_update(&backend_app);
            backend_app.cleanup_before_exit();
        })
        .build()
        .map_err(UpdateDownloadError::from_updater_error)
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

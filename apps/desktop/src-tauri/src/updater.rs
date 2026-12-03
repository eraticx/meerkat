use std::time::Duration;

use semver::Version;
use serde::Deserialize;

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/eraticx/meerkat/releases/latest";
const RELEASE_TAG_URL: &str = "https://github.com/eraticx/meerkat/releases/tag";

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
}

/// Returns the latest stable GitHub tag only when it is newer than the packaged app version.
/// Unavailable releases, invalid tags and HTTP failures are reported as errors.
#[tauri::command]
pub(crate) async fn check_update(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let release = fetch_latest_release()
        .await
        .map_err(|error| error.to_string())?;
    let version = parse_release_tag(&release.tag_name).map_err(|error| error.to_string())?;
    let is_newer =
        version.pre.is_empty() && version.cmp_precedence(&app.package_info().version).is_gt();

    Ok(is_newer.then_some(release.tag_name))
}

/// Opens a SemVer release tag for this repository in the system browser, never an arbitrary URL.
/// Returns an error if the tag is invalid or the browser cannot be launched.
#[tauri::command]
pub(crate) fn open_update_release(tag: String) -> Result<(), String> {
    parse_release_tag(&tag).map_err(|error| error.to_string())?;
    open::that_detached(format!("{RELEASE_TAG_URL}/{tag}")).map_err(|error| error.to_string())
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

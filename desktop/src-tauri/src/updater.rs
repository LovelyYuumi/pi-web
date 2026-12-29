use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

use crate::daemon::{self, is_newer_semver};

const GITHUB_LATEST_API: &str = "https://api.github.com/repos/LovelyYuumi/pi-web/releases/latest";
const GITHUB_RELEASES_URL: &str = "https://github.com/LovelyYuumi/pi-web/releases";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_notes: Option<String>,
    pub release_url: String,
    pub native_updater_ready: bool,
}

#[derive(Debug, Deserialize)]
struct GithubLatestRelease {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    body: Option<String>,
}

fn emit_progress(
    app: &AppHandle,
    phase: &str,
    percent: u32,
    downloaded: Option<u64>,
    total: Option<u64>,
) {
    if let Some(win) = app.get_webview_window("main") {
        let payload = serde_json::json!({
            "phase": phase,
            "percent": percent.min(100),
            "downloadedBytes": downloaded,
            "totalBytes": total,
        });
        let js = format!(
            "window.__PI_STUDIO_DESKTOP_UPDATE_PROGRESS__ && window.__PI_STUDIO_DESKTOP_UPDATE_PROGRESS__({});",
            payload
        );
        let _ = win.eval(&js);
    }
}

pub async fn check_update(app: &AppHandle) -> Result<DesktopUpdateCheckResult, String> {
    let current_version = app.package_info().version.to_string();

    // 1. Prefer Tauri v2 native updater when pubkey + endpoint are configured in the build.
    if crate::has_configured_updater(app) {
        if let Ok(updater) = app.updater() {
            match updater.check().await {
                Ok(Some(update)) => {
                    let latest = update.version.clone();
                    return Ok(DesktopUpdateCheckResult {
                        available: true,
                        current_version,
                        latest_version: Some(latest.clone()),
                        release_notes: update.body.clone(),
                        release_url: format!(
                            "https://github.com/LovelyYuumi/pi-web/releases/tag/v{latest}"
                        ),
                        native_updater_ready: true,
                    });
                }
                Ok(None) => {
                    return Ok(DesktopUpdateCheckResult {
                        available: false,
                        current_version,
                        latest_version: None,
                        release_notes: None,
                        release_url: GITHUB_RELEASES_URL.to_string(),
                        native_updater_ready: true,
                    });
                }
                Err(_) => {
                    // Fall through to GitHub Releases API check (e.g. local ad-hoc build or network fallback).
                }
            }
        }
    }

    // 2. Fallback: CORS-free GitHub Releases check (respects system proxy).
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .user_agent(format!("pi-studio-desktop/{current_version}"))
        .build()
        .map_err(|e| format!("初始化更新检查客户端失败：{e}"))?;

    let res = client
        .get(GITHUB_LATEST_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("无法连接 GitHub 检查更新：{e}"))?;

    if !res.status().is_success() {
        return Err(format!("GitHub 更新检查返回 HTTP {}", res.status()));
    }

    let release: GithubLatestRelease = res
        .json()
        .await
        .map_err(|e| format!("解析 GitHub Release 响应失败：{e}"))?;
    let latest = release.tag_name.trim().trim_start_matches('v').to_string();
    let available = is_newer_semver(&latest, &current_version);

    Ok(DesktopUpdateCheckResult {
        available,
        current_version,
        latest_version: Some(latest),
        release_notes: release.body,
        release_url: release.html_url,
        native_updater_ready: false,
    })
}

pub async fn install_update(app: &AppHandle) -> Result<(), String> {
    if !crate::has_configured_updater(app) {
        let _ = app.opener().open_url(GITHUB_RELEASES_URL, None::<&str>);
        return Err("当前构建未启用签名自更新，已为您打开 GitHub Releases 下载页。".to_string());
    }
    let updater = match app.updater() {
        Ok(u) => u,
        Err(_) => {
            let _ = app.opener().open_url(GITHUB_RELEASES_URL, None::<&str>);
            return Err("当前构建未启用签名自更新，已为您打开 GitHub Releases 下载页。".to_string());
        }
    };

    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("检查更新失败：{e}"))?
    else {
        return Ok(());
    };

    emit_progress(app, "downloading", 4, Some(0), None);
    let mut downloaded_total: u64 = 0;
    let app_for_progress = app.clone();
    let app_for_finish = app.clone();

    update
        .download_and_install(
            move |chunk_len, content_len| {
                downloaded_total = downloaded_total.saturating_add(chunk_len as u64);
                let pct = match content_len {
                    Some(total) if total > 0 => {
                        let ratio = (downloaded_total as f64 / total as f64).min(1.0);
                        (6.0 + ratio * 74.0).round() as u32
                    }
                    _ => 45,
                };
                emit_progress(
                    &app_for_progress,
                    "downloading",
                    pct,
                    Some(downloaded_total),
                    content_len,
                );
            },
            move || {
                emit_progress(&app_for_finish, "installing", 88, None, None);
            },
        )
        .await
        .map_err(|e| format!("下载或安装更新失败：{e}"))?;

    emit_progress(app, "restarting", 96, None, None);

    // Gracefully stop an idle desktop-owned daemon so the relaunched app starts the new server.
    let state_dir = daemon::resolve_state_dir();
    if let Some(live) = daemon::probe_live_daemon(&state_dir) {
        if let Some(status) = daemon::fetch_status(&live) {
            if status.launched_by.as_deref() == Some("desktop")
                && status.busy_sessions.is_empty()
                && status.active_automation_runs == 0
            {
                let _ = daemon::shutdown_daemon(&live, false, true);
            }
        }
    }

    app.restart();
}

use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
#[cfg(target_os = "macos")]
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonInfo {
    pub port: u16,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub launched_by: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonHealth {
    pub ok: bool,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub launched_by: Option<String>,
    pub port: u16,
    #[serde(default)]
    pub live_preview_port: Option<u16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStatus {
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub launched_by: Option<String>,
    #[serde(default)]
    pub connected_clients: usize,
    #[serde(default)]
    pub busy_sessions: Vec<serde_json::Value>,
    #[serde(default)]
    pub active_automation_runs: usize,
}

#[derive(Debug, Clone)]
pub struct LiveDaemon {
    pub port: u16,
    pub live_preview_port: Option<u16>,
    pub token: String,
    pub version: Option<String>,
    pub launched_by: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffResponse {
    pub handoff_code: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QuitPlan {
    /// External CLI daemon (or no daemon running): just exit the desktop window.
    ExitOnly,
    /// Desktop-owned daemon with no active work or external browser tabs: stop it and exit.
    ShutdownAndExit,
    /// Desktop-owned daemon has active tasks or external browser tabs: ask user to keep background alive.
    PromptKeepBackground {
        busy_count: usize,
        external_clients: usize,
    },
}

/// Pure decision function for smart `Cmd+Q` exit behavior.
pub fn evaluate_quit_plan(status: Option<&DaemonStatus>, desktop_window_connected: bool) -> QuitPlan {
    let Some(st) = status else {
        return QuitPlan::ExitOnly;
    };
    if !st.running {
        return QuitPlan::ExitOnly;
    }
    if st.launched_by.as_deref() != Some("desktop") {
        return QuitPlan::ExitOnly;
    }
    let busy_count = st.busy_sessions.len() + st.active_automation_runs;
    let own_clients = if desktop_window_connected { 1 } else { 0 };
    let external_clients = st.connected_clients.saturating_sub(own_clients);
    if busy_count == 0 && external_clients == 0 {
        QuitPlan::ShutdownAndExit
    } else {
        QuitPlan::PromptKeepBackground {
            busy_count,
            external_clients,
        }
    }
}

/// Parse `--project <id>` or `--project=<id>` from CLI argv (used by `piw --app`).
pub fn extract_project_arg<S: AsRef<str>>(args: &[S]) -> Option<String> {
    let mut iter = args.iter().map(|s| s.as_ref());
    while let Some(arg) = iter.next() {
        if arg == "--project" {
            if let Some(val) = iter.next() {
                let clean = val.trim();
                if !clean.is_empty() {
                    return Some(clean.to_string());
                }
            }
        } else if let Some(rest) = arg.strip_prefix("--project=") {
            let clean = rest.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

/// Compare two `X.Y.Z` semver strings; returns `true` when `app_ver > daemon_ver`.
pub fn is_newer_semver(app_ver: &str, daemon_ver: &str) -> bool {
    let parse = |s: &str| -> Option<(u64, u64, u64)> {
        let trimmed = s.trim().trim_start_matches('v');
        let mut parts = trimmed.split('.');
        let a = parts.next()?.parse().ok()?;
        let b = parts.next()?.parse().ok()?;
        let c = parts.next()?.split('-').next()?.parse().ok()?;
        Some((a, b, c))
    };
    match (parse(app_ver), parse(daemon_ver)) {
        (Some(a), Some(d)) => a > d,
        _ => false,
    }
}

/// Resolve Pi Studio state dir matching `src/server/state-files.ts` (`PI_WEB_STATE_DIR` -> `~/.pi/studio`).
pub fn resolve_state_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("PI_WEB_STATE_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".pi")
        .join("studio")
}

fn loopback_client(timeout_ms: u64) -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(timeout_ms))
        .build()
        .map_err(|e| format!("无法初始化本地 HTTP 客户端：{e}"))
}

pub fn probe_live_daemon(state_dir: &Path) -> Option<LiveDaemon> {
    let info_raw = fs::read_to_string(state_dir.join("daemon.json")).ok()?;
    let info: DaemonInfo = serde_json::from_str(&info_raw).ok()?;
    let token = fs::read_to_string(state_dir.join("control.token"))
        .ok()?
        .trim()
        .to_string();
    if token.is_empty() || info.port == 0 {
        return None;
    }
    let client = loopback_client(1500).ok()?;
    let url = format!("http://127.0.0.1:{}/internal/health", info.port);
    let res = client
        .get(&url)
        .header("x-pi-web-control", &token)
        .send()
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let health: DaemonHealth = res.json().ok()?;
    if !health.ok {
        return None;
    }
    Some(LiveDaemon {
        port: health.port,
        live_preview_port: health.live_preview_port,
        token,
        version: health.version.or(info.version),
        launched_by: health.launched_by.or(info.launched_by),
    })
}

pub fn fetch_status(daemon: &LiveDaemon) -> Option<DaemonStatus> {
    let client = loopback_client(2000).ok()?;
    let url = format!("http://127.0.0.1:{}/internal/status", daemon.port);
    let res = client
        .get(&url)
        .header("x-pi-web-control", &daemon.token)
        .send()
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    res.json().ok()
}

/// Decide whether a running daemon should be upgraded (when idle) to this desktop build.
pub fn should_upgrade_daemon(app_ver: &str, existing: &LiveDaemon) -> bool {
    // Legacy <= 0.30.2 CLI daemons omit `version` and `livePreviewPort` from `/internal/health`
    // and lack `POST /internal/handoff`. Upgrade them automatically when idle.
    let Some(daemon_ver) = existing.version.as_deref() else {
        return true;
    };
    if existing.live_preview_port.is_none() {
        return true;
    }
    is_newer_semver(app_ver, daemon_ver)
}

/// Extract the most recently opened existing project `cwd` from `<state-dir>/projects.json`
/// so we can fall back to legacy `POST /internal/open-project` if a busy older daemon lacks `/internal/handoff`.
fn pick_existing_project_cwd_from_json(raw: &str, project_id: Option<&str>) -> Option<String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct StoredProject {
        #[serde(default)]
        project_id: String,
        #[serde(default)]
        cwd: String,
        #[serde(default)]
        last_opened_at: u64,
    }
    #[derive(Deserialize)]
    struct StoredProjectsFile {
        #[serde(default)]
        projects: Vec<StoredProject>,
    }
    let parsed: StoredProjectsFile = serde_json::from_str(raw).ok()?;
    if let Some(pid) = project_id {
        if let Some(hit) = parsed
            .projects
            .iter()
            .find(|p| p.project_id == pid && !p.cwd.trim().is_empty())
        {
            return Some(hit.cwd.clone());
        }
    }
    parsed
        .projects
        .into_iter()
        .filter(|p| !p.cwd.trim().is_empty())
        .max_by_key(|p| p.last_opened_at)
        .map(|p| p.cwd)
}

pub fn mint_handoff(daemon: &LiveDaemon, project_id: Option<&str>) -> Result<String, String> {
    let client = loopback_client(3000)?;
    let url = format!("http://127.0.0.1:{}/internal/handoff", daemon.port);
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Body<'a> {
        #[serde(skip_serializing_if = "Option::is_none")]
        project_id: Option<&'a str>,
    }
    let res = client
        .post(&url)
        .header("x-pi-web-control", &daemon.token)
        .json(&Body { project_id })
        .send()
        .map_err(|e| format!("无法获取一次性连接凭证：{e}"))?;

    if res.status() == reqwest::StatusCode::NOT_FOUND {
        // Busy legacy daemon (<= 0.30.2) without `/internal/handoff`: reuse `/internal/open-project`
        // with an already-registered project path so we never create spurious projects.
        let projects_raw = fs::read_to_string(resolve_state_dir().join("projects.json")).ok();
        if let Some(cwd) = projects_raw
            .as_deref()
            .and_then(|raw| pick_existing_project_cwd_from_json(raw, project_id))
        {
            let fallback_url = format!("http://127.0.0.1:{}/internal/open-project", daemon.port);
            let fb_res = client
                .post(&fallback_url)
                .header("x-pi-web-control", &daemon.token)
                .json(&serde_json::json!({ "cwd": cwd, "implicit": true }))
                .send()
                .map_err(|e| format!("连接旧版后台服务失败：{e}"))?;
            if fb_res.status().is_success() {
                let payload: HandoffResponse = fb_res
                    .json()
                    .map_err(|e| format!("解析一次性连接凭证失败：{e}"))?;
                return Ok(format!("{}/#code={}", payload.url, payload.handoff_code));
            }
        }
        return Err(
            "检测到旧版 Pi Studio 后台服务正在运行且暂无法自动升级。请等待任务结束后点击重试，或在终端执行 piw restart。".to_string()
        );
    }

    if !res.status().is_success() {
        return Err(format!("获取一次性连接凭证失败（HTTP {}）", res.status()));
    }
    let payload: HandoffResponse = res
        .json()
        .map_err(|e| format!("解析一次性连接凭证失败：{e}"))?;
    let mut target = format!("{}/#code={}", payload.url, payload.handoff_code);
    if let Some(pid) = project_id {
        if !pid.trim().is_empty() {
            target.push_str("&project=");
            target.push_str(pid.trim());
        }
    }
    Ok(target)
}

pub fn shutdown_daemon(daemon: &LiveDaemon, force: bool, restarting: bool) -> Result<(), String> {
    let client = loopback_client(4000)?;
    let url = format!("http://127.0.0.1:{}/internal/shutdown", daemon.port);
    let res = client
        .post(&url)
        .header("x-pi-web-control", &daemon.token)
        .json(&serde_json::json!({ "force": force, "restarting": restarting }))
        .send()
        .map_err(|e| format!("请求停止后台服务失败：{e}"))?;
    if !res.status().is_success() {
        return Err(format!("后台服务拒绝停止（HTTP {}）", res.status()));
    }
    // Wait briefly until health probe drops so restarts don't race the listening port.
    let deadline = Instant::now() + Duration::from_secs(4);
    let state_dir = resolve_state_dir();
    while Instant::now() < deadline {
        if probe_live_daemon(&state_dir).is_none() {
            break;
        }
        thread::sleep(Duration::from_millis(120));
    }
    Ok(())
}

/// Capture the user's login-shell PATH on macOS with a strict timeout so Finder/Dock launches
/// find Homebrew, nvm/fnm/volta, git, gh, pi, python3, and language servers without stalling
/// on slow interactive `.zshrc` plugins (oh-my-zsh, conda init, etc.).
#[cfg(target_os = "macos")]
fn resolve_enriched_path() -> String {
    static CACHED_PATH: OnceLock<String> = OnceLock::new();
    CACHED_PATH
        .get_or_init(|| {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
            let mut merged = Vec::<String>::new();
            let mut push_unique = |seg: &str| {
                if !seg.is_empty() && !merged.iter().any(|x| x == seg) {
                    merged.push(seg.to_string());
                }
            };

            // Use non-interactive login shell (`-lc`) under a 1.5s budget so startup stays snappy.
            if let Ok(mut child) = Command::new(&shell)
                .args(["-lc", "printf '__PI_PATH_START__%s__PI_PATH_END__' \"$PATH\""])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
            {
                let deadline = Instant::now() + Duration::from_millis(1500);
                let mut exited_ok = false;
                while Instant::now() < deadline {
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            exited_ok = status.success();
                            break;
                        }
                        Ok(None) => thread::sleep(Duration::from_millis(15)),
                        Err(_) => break,
                    }
                }
                if exited_ok {
                    if let Ok(output) = child.wait_with_output() {
                        let stdout = String::from_utf8_lossy(&output.stdout);
                        if let Some(start) = stdout.find("__PI_PATH_START__") {
                            let rest = &stdout[start + "__PI_PATH_START__".len()..];
                            if let Some(end) = rest.find("__PI_PATH_END__") {
                                for seg in rest[..end].split(':') {
                                    push_unique(seg);
                                }
                            }
                        }
                    }
                } else {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }

            let current = std::env::var("PATH").unwrap_or_default();
            for seg in current.split(':') {
                push_unique(seg);
            }
            let home = dirs::home_dir().unwrap_or_default();
            for fallback in [
                home.join(".local/bin"),
                home.join(".npm-global/bin"),
                home.join(".volta/bin"),
                home.join(".fnm/current/bin"),
                home.join(".asdf/shims"),
                home.join(".local/share/mise/shims"),
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/usr/local/bin"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/bin"),
            ] {
                if fallback.is_dir() {
                    push_unique(&fallback.to_string_lossy());
                }
            }
            merged.join(":")
        })
        .clone()
}

#[cfg(not(target_os = "macos"))]
fn resolve_enriched_path() -> String {
    std::env::var("PATH").unwrap_or_default()
}

fn resolve_bundled_runtime(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let node_name = if cfg!(target_os = "windows") { "node.exe" } else { "node" };

    // 1. Production bundled resources inside .app / Windows install dir
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled_node = res_dir.join("node").join(node_name);
        let bundled_daemon = res_dir.join("server").join("dist").join("daemon.js");
        if bundled_node.is_file() && bundled_daemon.is_file() {
            return Ok((bundled_node, bundled_daemon));
        }
    }

    // 2. Local development checkout fallback (`desktop/src-tauri` -> repo root `dist/daemon.js`)
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let staged_node = manifest_dir.join("resources").join("node").join(node_name);
    let staged_daemon = manifest_dir
        .join("resources")
        .join("server")
        .join("dist")
        .join("daemon.js");
    if staged_node.is_file() && staged_daemon.is_file() {
        return Ok((staged_node, staged_daemon));
    }

    let dev_daemon = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .map(|root| root.join("dist").join("daemon.js"));
    if let Some(daemon_js) = dev_daemon.filter(|p| p.is_file()) {
        return Ok((PathBuf::from(node_name), daemon_js));
    }

    Err("找不到内置的 Pi Studio 服务端与 Node.js 运行时，请重新安装桌面版或先运行构建脚本。".to_string())
}

/// Ensure a healthy Pi Studio daemon is running and return connection coordinates.
/// Reuses an existing compatible daemon (e.g. from `piw` CLI); starts the bundled
/// daemon when absent (or transparently upgrades an idle older daemon).
pub fn ensure_daemon_running(app: &AppHandle) -> Result<LiveDaemon, String> {
    let state_dir = resolve_state_dir();
    fs::create_dir_all(&state_dir).map_err(|e| format!("无法创建状态目录：{e}"))?;

    let app_version = app.package_info().version.to_string();

    if let Some(existing) = probe_live_daemon(&state_dir) {
        if should_upgrade_daemon(&app_version, &existing) {
            if let Some(status) = fetch_status(&existing) {
                let idle = status.busy_sessions.is_empty() && status.active_automation_runs == 0;
                if idle {
                    // Restarting gracefully keeps open browser tabs auto-reconnecting seamlessly.
                    let _ = shutdown_daemon(&existing, false, true);
                } else {
                    return Ok(existing);
                }
            } else {
                return Ok(existing);
            }
        } else {
            return Ok(existing);
        }
    }

    let (node_bin, daemon_js) = resolve_bundled_runtime(app)?;
    let log_path = state_dir.join("daemon.log");
    let log_file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("无法打开守护进程日志文件：{e}"))?;
    let log_err = log_file
        .try_clone()
        .map_err(|e| format!("无法复制日志句柄：{e}"))?;

    let mut enriched_path = resolve_enriched_path();
    if let Some(node_dir) = node_bin.parent().filter(|p| !p.as_os_str().is_empty()) {
        let sep = if cfg!(target_os = "windows") { ";" } else { ":" };
        let dir_str = node_dir.to_string_lossy();
        if !enriched_path.split(sep).any(|seg| seg == dir_str.as_ref()) {
            if !enriched_path.is_empty() {
                enriched_path.push_str(sep);
            }
            enriched_path.push_str(&dir_str);
        }
    }

    let mut cmd = Command::new(&node_bin);
    cmd.arg(&daemon_js)
        .args([
            "--preferred-port",
            "4721",
            "--state-dir",
            &state_dir.to_string_lossy(),
            "--launched-by",
            "desktop",
        ])
        .env("PI_STUDIO_DESKTOP", "1")
        .env("PATH", enriched_path)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err));

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动本地 Pi Studio 服务失败（{}）：{e}", node_bin.display()))?;

    // Allow generous startup time on first launch (managed Pi CLI download may run once).
    let deadline = Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        if let Some(live) = probe_live_daemon(&state_dir) {
            return Ok(live);
        }
        if let Ok(Some(exit)) = child.try_wait() {
            let tail = read_log_tail(&log_path, 12);
            return Err(format!(
                "本地 Pi Studio 服务启动后提前退出（退出码 {:?}）。\n{}",
                exit.code(),
                tail
            ));
        }
        thread::sleep(Duration::from_millis(140));
    }

    let tail = read_log_tail(&log_path, 12);
    Err(format!("等待本地 Pi Studio 服务就绪超时。\n{tail}"))
}

fn read_log_tail(path: &Path, max_lines: usize) -> String {
    match fs::read_to_string(path) {
        Ok(text) => {
            let lines: Vec<&str> = text.lines().collect();
            let start = lines.len().saturating_sub(max_lines);
            lines[start..].join("\n")
        }
        Err(_) => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_project_arg_variants() {
        assert_eq!(
            extract_project_arg(&["pi-studio", "--project", "proj-abc"]),
            Some("proj-abc".to_string())
        );
        assert_eq!(
            extract_project_arg(&["pi-studio", "--project=proj-xyz"]),
            Some("proj-xyz".to_string())
        );
        assert_eq!(extract_project_arg(&["pi-studio"]), None);
    }

    #[test]
    fn compares_semver_correctly() {
        assert!(is_newer_semver("0.31.0", "0.30.2"));
        assert!(is_newer_semver("1.0.0", "0.99.9"));
        assert!(!is_newer_semver("0.30.2", "0.30.2"));
        assert!(!is_newer_semver("0.30.1", "0.30.2"));
    }

    #[test]
    fn detects_legacy_and_outdated_daemons_for_upgrade() {
        let base = LiveDaemon {
            port: 4721,
            live_preview_port: Some(50123),
            token: "tok".into(),
            version: Some("0.30.2".into()),
            launched_by: Some("cli".into()),
        };
        assert!(!should_upgrade_daemon("0.30.2", &base));
        assert!(should_upgrade_daemon("0.31.0", &base));
        // Legacy <= 0.30.2 daemon lacking version/livePreviewPort must upgrade when idle
        assert!(should_upgrade_daemon(
            "0.30.2",
            &LiveDaemon {
                version: None,
                live_preview_port: None,
                ..base.clone()
            }
        ));
        assert!(should_upgrade_daemon(
            "0.30.2",
            &LiveDaemon {
                live_preview_port: None,
                ..base
            }
        ));
    }

    #[test]
    fn picks_existing_project_cwd_for_legacy_handoff_fallback() {
        let raw = r#"{"projects":[
            {"projectId":"p1","cwd":"/tmp/older","lastOpenedAt":100},
            {"projectId":"p2","cwd":"/tmp/newer","lastOpenedAt":200}
        ]}"#;
        assert_eq!(
            pick_existing_project_cwd_from_json(raw, None),
            Some("/tmp/newer".to_string())
        );
        assert_eq!(
            pick_existing_project_cwd_from_json(raw, Some("p1")),
            Some("/tmp/older".to_string())
        );
        assert_eq!(pick_existing_project_cwd_from_json(r#"{"projects":[]}"#, None), None);
    }

    #[test]
    fn evaluates_smart_quit_plans() {
        // CLI-launched daemon is never stopped on desktop Cmd+Q
        let cli_status = DaemonStatus {
            running: true,
            launched_by: Some("cli".into()),
            connected_clients: 1,
            busy_sessions: vec![],
            active_automation_runs: 0,
        };
        assert_eq!(evaluate_quit_plan(Some(&cli_status), true), QuitPlan::ExitOnly);

        // Idle desktop daemon with only our desktop window connected shuts down cleanly
        let idle_desktop = DaemonStatus {
            running: true,
            launched_by: Some("desktop".into()),
            connected_clients: 1,
            busy_sessions: vec![],
            active_automation_runs: 0,
        };
        assert_eq!(
            evaluate_quit_plan(Some(&idle_desktop), true),
            QuitPlan::ShutdownAndExit
        );

        // Desktop daemon with an extra browser tab prompts to keep background alive
        let shared_desktop = DaemonStatus {
            connected_clients: 2,
            ..idle_desktop.clone()
        };
        assert_eq!(
            evaluate_quit_plan(Some(&shared_desktop), true),
            QuitPlan::PromptKeepBackground {
                busy_count: 0,
                external_clients: 1
            }
        );

        // Desktop daemon with a busy session prompts to keep background alive
        let busy_desktop = DaemonStatus {
            busy_sessions: vec![serde_json::json!({"sessionKey": "p:s"})],
            ..idle_desktop
        };
        assert_eq!(
            evaluate_quit_plan(Some(&busy_desktop), true),
            QuitPlan::PromptKeepBackground {
                busy_count: 1,
                external_clients: 0
            }
        );
    }
}

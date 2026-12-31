mod daemon;
mod updater;

use daemon::{LiveDaemon, QuitPlan};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::image::Image;
#[cfg(target_os = "macos")]
use tauri::menu::Submenu;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, State, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use url::Url;

pub struct DesktopState {
    pub daemon: Mutex<Option<LiveDaemon>>,
    pub allow_exit: AtomicBool,
    pub quit_prompt_open: AtomicBool,
}

impl Default for DesktopState {
    fn default() -> Self {
        Self {
            daemon: Mutex::new(None),
            allow_exit: AtomicBool::new(false),
            quit_prompt_open: AtomicBool::new(false),
        }
    }
}

/// Only accept Tauri IPC commands from the splash screen or our exact bound loopback daemon origin.
fn is_trusted_webview_url(url: &Url, daemon_port: Option<u16>) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" => {
            let host = url.host_str().unwrap_or("");
            if host == "tauri.localhost" {
                return true;
            }
            if let Some(port) = daemon_port {
                return (host == "127.0.0.1" || host == "localhost") && url.port_or_known_default() == Some(port);
            }
            false
        }
        _ => false,
    }
}

/// Allow top-level daemon pages plus the isolated Live Preview iframe origin and internal
/// blank/blob frames without granting Tauri IPC trust to any non-daemon origin.
fn is_allowed_webview_navigation(
    url: &Url,
    daemon_port: Option<u16>,
    live_preview_port: Option<u16>,
) -> bool {
    if is_trusted_webview_url(url, daemon_port) && url.path() != "/guide.html" {
        return true;
    }
    if url.scheme() == "http" {
        let host = url.host_str().unwrap_or("");
        if let Some(preview_port) = live_preview_port {
            if (host == "127.0.0.1" || host == "localhost")
                && url.port_or_known_default() == Some(preview_port)
            {
                return true;
            }
        }
    }
    matches!(url.scheme(), "about" | "blob" | "data")
}

fn verify_caller(webview: &Webview, state: &DesktopState) -> Result<(), String> {
    let url = webview.url().map_err(|_| "无法读取调用来源".to_string())?;
    let port = state.daemon.lock().ok().and_then(|g| g.as_ref().map(|d| d.port));
    if is_trusted_webview_url(&url, port) {
        Ok(())
    } else {
        Err("拒绝来自非受信页面的桌面接口调用".to_string())
    }
}

fn is_safe_external_url(raw: &str) -> bool {
    match Url::parse(raw.trim()) {
        Ok(u) => matches!(u.scheme(), "http" | "https"),
        Err(_) => false,
    }
}

fn theme_icon_bytes(palette: &str) -> Option<(&'static str, &'static [u8])> {
    match palette.trim().to_ascii_lowercase().as_str() {
        "jade" => Some(("jade", include_bytes!("../icons/theme-jade.png"))),
        "blueprint" => Some(("blueprint", include_bytes!("../icons/theme-blueprint.png"))),
        "prism" => Some(("prism", include_bytes!("../icons/theme-prism.png"))),
        "forge" => Some(("forge", include_bytes!("../icons/theme-forge.png"))),
        "aurora" => Some(("aurora", include_bytes!("../icons/theme-aurora.png"))),
        "sakura" => Some(("sakura", include_bytes!("../icons/theme-sakura.png"))),
        "astral" => Some(("astral", include_bytes!("../icons/theme-astral.png"))),
        "eclipse" => Some(("eclipse", include_bytes!("../icons/theme-eclipse.png"))),
        "abyss" => Some(("abyss", include_bytes!("../icons/theme-abyss.png"))),
        "xuan" => Some(("xuan", include_bytes!("../icons/theme-xuan.png"))),
        "fizz" => Some(("fizz", include_bytes!("../icons/theme-fizz.png"))),
        "honey" => Some(("honey", include_bytes!("../icons/theme-honey.png"))),
        _ => None,
    }
}

fn desktop_palette_state_path() -> std::path::PathBuf {
    daemon::resolve_state_dir().join("desktop-palette")
}

fn read_saved_desktop_palette() -> Option<String> {
    std::fs::read_to_string(desktop_palette_state_path())
        .ok()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| theme_icon_bytes(s).is_some())
}

fn save_desktop_palette(palette: &str) {
    let path = desktop_palette_state_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, palette);
}

#[cfg(target_os = "macos")]
fn apply_theme_icon(app: &AppHandle, palette: &str) -> Result<&'static str, String> {
    let Some((canonical, png_bytes)) = theme_icon_bytes(palette) else {
        return Err(format!("不支持的主题图标色板：{palette}"));
    };
    app.run_on_main_thread(move || {
        use objc2::AnyThread;
        use objc2_app_kit::{NSApplication, NSImage};
        use objc2_foundation::{MainThreadMarker, NSData};

        if let Some(mtm) = MainThreadMarker::new() {
            let data = NSData::with_bytes(png_bytes);
            if let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) {
                let ns_app = NSApplication::sharedApplication(mtm);
                unsafe {
                    ns_app.setApplicationIconImage(Some(&image));
                }
            }
        }
    })
    .map_err(|e| format!("更新 macOS 桌面图标失败：{e}"))?;
    Ok(canonical)
}

#[cfg(not(target_os = "macos"))]
fn apply_theme_icon(app: &AppHandle, palette: &str) -> Result<&'static str, String> {
    let Some((canonical, png_bytes)) = theme_icon_bytes(palette) else {
        return Err(format!("不支持的主题图标色板：{palette}"));
    };
    let img = Image::from_bytes(png_bytes).map_err(|e| format!("解析主题图标失败：{e}"))?;
    if let Some(win) = app.get_webview_window("main") {
        win.set_icon(img.clone())
            .map_err(|e| format!("更新窗口图标失败：{e}"))?;
    }
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_icon(Some(img));
    }
    Ok(canonical)
}

pub fn show_and_focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.eval(
            "window.__PI_STUDIO_DESKTOP_SET_HIDDEN__ && window.__PI_STUDIO_DESKTOP_SET_HIDDEN__(false);",
        );
    }
}

fn navigate_to_project_in_window(app: &AppHandle, project_id: &str) {
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(encoded) = serde_json::to_string(project_id) {
            let js = format!(
                "window.__PI_STUDIO_DESKTOP_NAVIGATE__ && window.__PI_STUDIO_DESKTOP_NAVIGATE__({encoded});"
            );
            let _ = win.eval(&js);
        }
    }
}

fn open_current_in_system_browser(app: &AppHandle, path_and_hash: Option<&str>) -> Result<(), String> {
    let state = app.state::<DesktopState>();
    let live = {
        let guard = state.daemon.lock().map_err(|_| "状态锁异常".to_string())?;
        guard.clone()
    }
    .or_else(|| daemon::probe_live_daemon(&daemon::resolve_state_dir()));

    let Some(daemon) = live else {
        return Err("本地 Pi Studio 服务尚未就绪".to_string());
    };
    let mut url = daemon::mint_handoff(&daemon, None)?;
    if let Some(extra) = path_and_hash {
        let trimmed = extra.trim();
        if trimmed.starts_with('/') && !trimmed.contains("://") && !trimmed.contains('\n') {
            url = format!("http://127.0.0.1:{}{}", daemon.port, trimmed);
        }
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("打开系统浏览器失败：{e}"))
}

fn boot_daemon_and_load(app: AppHandle, initial_project_id: Option<String>) {
    std::thread::spawn(move || {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.eval(
                "window.__PI_STUDIO_SPLASH_STATUS__ && window.__PI_STUDIO_SPLASH_STATUS__('正在启动或连接本地 Pi Studio 服务…');",
            );
        }
        match daemon::ensure_daemon_running(&app) {
            Ok(live) => {
                if let Ok(mut guard) = app.state::<DesktopState>().daemon.lock() {
                    *guard = Some(live.clone());
                }
                match daemon::mint_handoff(&live, initial_project_id.as_deref()) {
                    Ok(handoff_url) => {
                        if let (Some(win), Ok(parsed)) =
                            (app.get_webview_window("main"), Url::parse(&handoff_url))
                        {
                            let _ = win.navigate(parsed);
                        }
                    }
                    Err(err) => {
                        report_splash_error(&app, &err);
                    }
                }
            }
            Err(err) => {
                report_splash_error(&app, &err);
            }
        }
    });
}

fn report_splash_error(app: &AppHandle, message: &str) {
    if let Some(win) = app.get_webview_window("main") {
        if let Ok(encoded) = serde_json::to_string(message) {
            let _ = win.eval(&format!(
                "window.__PI_STUDIO_SPLASH_ERROR__ && window.__PI_STUDIO_SPLASH_ERROR__({encoded});"
            ));
        }
    }
}

fn trigger_smart_quit(app: AppHandle, force_stop_daemon: bool) {
    let state = app.state::<DesktopState>();
    if state.quit_prompt_open.swap(true, Ordering::SeqCst) {
        return;
    }

    std::thread::spawn(move || {
        let live = app
            .state::<DesktopState>()
            .daemon
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .or_else(|| daemon::probe_live_daemon(&daemon::resolve_state_dir()));

        let status = live.as_ref().and_then(daemon::fetch_status);
        let desktop_connected = app
            .get_webview_window("main")
            .and_then(|w| w.url().ok())
            .map(|u| u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "localhost")))
            .unwrap_or(false);

        if force_stop_daemon {
            if let Some(ref d) = live {
                let busy = status
                    .as_ref()
                    .map(|s| s.busy_sessions.len() + s.active_automation_runs)
                    .unwrap_or(0);
                if busy > 0 {
                    let confirm = app
                        .dialog()
                        .message(format!(
                            "当前仍有 {busy} 个运行中或等待确认的任务。确定要强制停止本地服务并退出吗？"
                        ))
                        .title("停止 Pi Studio 服务")
                        .kind(MessageDialogKind::Warning)
                        .buttons(MessageDialogButtons::OkCancelCustom(
                            "强制停止并退出".into(),
                            "取消".into(),
                        ))
                        .blocking_show();
                    if !confirm {
                        app.state::<DesktopState>()
                            .quit_prompt_open
                            .store(false, Ordering::SeqCst);
                        return;
                    }
                    let _ = daemon::shutdown_daemon(d, true, false);
                } else {
                    let _ = daemon::shutdown_daemon(d, false, false);
                }
            }
            app.state::<DesktopState>()
                .allow_exit
                .store(true, Ordering::SeqCst);
            app.exit(0);
            return;
        }

        match daemon::evaluate_quit_plan(status.as_ref(), desktop_connected) {
            QuitPlan::ExitOnly => {
                app.state::<DesktopState>()
                    .allow_exit
                    .store(true, Ordering::SeqCst);
                app.exit(0);
            }
            QuitPlan::ShutdownAndExit => {
                if let Some(ref d) = live {
                    let _ = daemon::shutdown_daemon(d, false, false);
                }
                app.state::<DesktopState>()
                    .allow_exit
                    .store(true, Ordering::SeqCst);
                app.exit(0);
            }
            QuitPlan::PromptKeepBackground {
                busy_count,
                external_clients,
            } => {
                let mut reasons = Vec::new();
                if busy_count > 0 {
                    reasons.push(format!("{busy_count} 个进行中的任务"));
                }
                if external_clients > 0 {
                    reasons.push(format!("{external_clients} 个已连接的浏览器标签页"));
                }
                let detail = reasons.join("与 ");
                // Primary button safely keeps daemon alive; Cancel (and Esc) returns to window without killing anything.
                let keep_and_exit = app
                    .dialog()
                    .message(format!(
                        "检测到后台仍有 {detail}。\n\n退出桌面窗口后，后台服务将继续运行，不会中断任务或浏览器连接。\n（如需彻底停服，请使用菜单栏托盘的「停止后台服务并退出」。）"
                    ))
                    .title("退出 Pi Studio 桌面窗口")
                    .kind(MessageDialogKind::Info)
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        "保留后台并退出窗口".into(),
                        "取消".into(),
                    ))
                    .blocking_show();

                if keep_and_exit {
                    app.state::<DesktopState>()
                        .allow_exit
                        .store(true, Ordering::SeqCst);
                    app.exit(0);
                } else {
                    app.state::<DesktopState>()
                        .quit_prompt_open
                        .store(false, Ordering::SeqCst);
                }
            }
        }
    });
}

#[tauri::command]
fn desktop_open_external(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
    url: String,
) -> Result<(), String> {
    verify_caller(&webview, &state)?;
    if !is_safe_external_url(&url) {
        return Err("仅允许打开 http:// 或 https:// 链接".to_string());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("无法在浏览器打开链接：{e}"))
}

#[tauri::command]
fn desktop_open_in_browser(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
    path_and_hash: Option<String>,
) -> Result<(), String> {
    verify_caller(&webview, &state)?;
    open_current_in_system_browser(&app, path_and_hash.as_deref())
}

#[tauri::command]
fn desktop_notify(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
    title: String,
    body: Option<String>,
) -> Result<(), String> {
    verify_caller(&webview, &state)?;
    let mut builder = app.notification().builder().title(title);
    if let Some(text) = body.filter(|s| !s.trim().is_empty()) {
        builder = builder.body(text);
    }
    builder
        .show()
        .map_err(|e| format!("发送系统通知失败：{e}"))
}

#[tauri::command]
fn desktop_start_dragging(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
) -> Result<(), String> {
    verify_caller(&webview, &state)?;
    if let Some(win) = app.get_webview_window("main") {
        win.start_dragging()
            .map_err(|e| format!("拖拽窗口失败：{e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn desktop_toggle_maximize(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
) -> Result<(), String> {
    verify_caller(&webview, &state)?;
    if let Some(win) = app.get_webview_window("main") {
        if win.is_maximized().unwrap_or(false) {
            win.unmaximize()
                .map_err(|e| format!("还原窗口失败：{e}"))?;
        } else {
            win.maximize()
                .map_err(|e| format!("最大化窗口失败：{e}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
fn desktop_set_theme_icon(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
    palette: String,
) -> Result<(), String> {
    verify_caller(&webview, &state)?;
    let canonical = apply_theme_icon(&app, &palette)?;
    save_desktop_palette(canonical);
    Ok(())
}

#[tauri::command]
fn desktop_retry_boot(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
) -> Result<(), String> {
    verify_caller(&webview, &state)?;
    boot_daemon_and_load(app, None);
    Ok(())
}

#[tauri::command]
fn desktop_open_state_dir(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
) -> Result<(), String> {
    verify_caller(&webview, &state)?;
    let dir = daemon::resolve_state_dir();
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("无法打开状态目录：{e}"))
}

#[tauri::command]
async fn desktop_check_update(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
) -> Result<updater::DesktopUpdateCheckResult, String> {
    verify_caller(&webview, &state)?;
    updater::check_update(&app).await
}

#[tauri::command]
async fn desktop_install_update(
    app: AppHandle,
    webview: Webview,
    state: State<'_, DesktopState>,
) -> Result<(), String> {
    verify_caller(&webview, &state)?;
    updater::install_update(&app).await
}

#[cfg(target_os = "macos")]
fn setup_app_menu(app: &AppHandle) -> tauri::Result<()> {
    let open_browser = MenuItem::with_id(app, "menu-open-browser", "在浏览器中打开", true, Some("CmdOrCtrl+Shift+B"))?;
    let stop_and_quit = MenuItem::with_id(app, "menu-stop-and-quit", "停止后台服务并退出", true, None::<&str>)?;
    let quit_window = MenuItem::with_id(app, "menu-quit", "退出 Pi Studio", true, Some("CmdOrCtrl+Q"))?;

    let app_submenu = Submenu::with_items(
        app,
        "Pi Studio",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("关于 Pi Studio"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &open_browser,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("隐藏 Pi Studio"))?,
            &PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?,
            &PredefinedMenuItem::show_all(app, Some("全部显示"))?,
            &PredefinedMenuItem::separator(app)?,
            &stop_and_quit,
            &quit_window,
        ],
    )?;

    // Edit submenu is mandatory on macOS WKWebView so Cmd+C/V/X/A/Z work reliably.
    let edit_submenu = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("撤销"))?,
            &PredefinedMenuItem::redo(app, Some("重做"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("剪切"))?,
            &PredefinedMenuItem::copy(app, Some("拷贝"))?,
            &PredefinedMenuItem::paste(app, Some("粘贴"))?,
            &PredefinedMenuItem::select_all(app, Some("全选"))?,
        ],
    )?;

    let window_submenu = Submenu::with_items(
        app,
        "窗口",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some("最小化"))?,
            &PredefinedMenuItem::maximize(app, Some("缩放"))?,
            &PredefinedMenuItem::close_window(app, Some("关闭窗口（后台保活）"))?,
        ],
    )?;

    let menu = Menu::with_items(app, &[&app_submenu, &edit_submenu, &window_submenu])?;
    app.set_menu(menu)?;

    app.on_menu_event(|app_handle, event| match event.id().as_ref() {
        "menu-open-browser" => {
            let _ = open_current_in_system_browser(app_handle, None);
        }
        "menu-stop-and-quit" => {
            trigger_smart_quit(app_handle.clone(), true);
        }
        "menu-quit" => {
            trigger_smart_quit(app_handle.clone(), false);
        }
        _ => {}
    });

    Ok(())
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "tray-show", "显示 Pi Studio", true, None::<&str>)?;
    let browser_item = MenuItem::with_id(app, "tray-browser", "在浏览器中打开", true, None::<&str>)?;
    let restart_item = MenuItem::with_id(app, "tray-restart-daemon", "重连本地服务", true, None::<&str>)?;
    let stop_quit_item = MenuItem::with_id(app, "tray-stop-quit", "停止后台服务并退出", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "tray-quit", "退出桌面窗口", true, None::<&str>)?;

    let tray_menu = Menu::with_items(
        app,
        &[
            &show_item,
            &browser_item,
            &PredefinedMenuItem::separator(app)?,
            &restart_item,
            &PredefinedMenuItem::separator(app)?,
            &stop_quit_item,
            &quit_item,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let icon_bytes: &[u8] = include_bytes!("../icons/tray-template.png");
    #[cfg(not(target_os = "macos"))]
    let icon_bytes: &[u8] = include_bytes!("../icons/tray-color.png");

    let tray_image = Image::from_bytes(icon_bytes)?;

    #[cfg(target_os = "macos")]
    let builder = TrayIconBuilder::with_id("main-tray")
        .icon_templated(tray_image)
        .tooltip("Pi Studio")
        .menu(&tray_menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            "tray-show" => show_and_focus_main_window(app_handle),
            "tray-browser" => {
                let _ = open_current_in_system_browser(app_handle, None);
            }
            "tray-restart-daemon" => {
                show_and_focus_main_window(app_handle);
                boot_daemon_and_load(app_handle.clone(), None);
            }
            "tray-stop-quit" => trigger_smart_quit(app_handle.clone(), true),
            "tray-quit" => trigger_smart_quit(app_handle.clone(), false),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_main_window(tray.app_handle());
            }
        });

    #[cfg(not(target_os = "macos"))]
    let builder = TrayIconBuilder::with_id("main-tray")
        .icon(tray_image)
        .tooltip("Pi Studio")
        .menu(&tray_menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            "tray-show" => show_and_focus_main_window(app_handle),
            "tray-browser" => {
                let _ = open_current_in_system_browser(app_handle, None);
            }
            "tray-restart-daemon" => {
                show_and_focus_main_window(app_handle);
                boot_daemon_and_load(app_handle.clone(), None);
            }
            "tray-stop-quit" => trigger_smart_quit(app_handle.clone(), true),
            "tray-quit" => trigger_smart_quit(app_handle.clone(), false),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_main_window(tray.app_handle());
            }
        });

    builder.build(app)?;
    Ok(())
}

fn create_main_window(app: &AppHandle) -> tauri::Result<()> {
    let platform_tag = if cfg!(target_os = "macos") { "macos" } else { "windows" };
    let version = app.package_info().version.to_string();
    let init_script = format!(
        "window.__PI_STUDIO_DESKTOP__ = {{ platform: {platform}, version: {ver} }}; document.documentElement && (document.documentElement.dataset.desktop = {platform});",
        platform = serde_json::to_string(platform_tag).unwrap_or_else(|_| "\"macos\"".to_string()),
        ver = serde_json::to_string(&version).unwrap_or_else(|_| "\"0.0.0\"".to_string()),
    );

    let app_for_nav = app.clone();
    let app_for_new = app.clone();

    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Pi Studio")
        .inner_size(1280.0, 840.0)
        .min_inner_size(860.0, 600.0)
        .center()
        .resizable(true)
        .visible(true)
        .initialization_script(&init_script)
        .on_navigation(move |url| {
            let state = app_for_nav.state::<DesktopState>();
            let (port, preview_port) = state
                .daemon
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(|d| (Some(d.port), d.live_preview_port)))
                .unwrap_or((None, None));
            if is_allowed_webview_navigation(url, port, preview_port) {
                return true;
            }
            if matches!(url.scheme(), "http" | "https") {
                let _ = app_for_nav.opener().open_url(url.as_str(), None::<&str>);
            }
            false
        })
        .on_new_window(move |url, _features| {
            if matches!(url.scheme(), "http" | "https") {
                let _ = app_for_new.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(16.0, 20.0));
    }

    let window = builder.build()?;
    let win_handle = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            // Single-window keep-alive: red close button hides window instead of quitting daemon,
            // and signals the WebView to pause canvas animations while hidden in the tray.
            api.prevent_close();
            let _ = win_handle.eval(
                "window.__PI_STUDIO_DESKTOP_SET_HIDDEN__ && window.__PI_STUDIO_DESKTOP_SET_HIDDEN__(true);",
            );
            let _ = win_handle.hide();
        }
    });

    Ok(())
}

fn has_configured_updater(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

pub fn run() {
    // Use ring so Windows/macOS builds stay free of external CMake/NASM toolchains.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();

    let initial_args: Vec<String> = std::env::args().collect();
    let initial_project = daemon::extract_project_arg(&initial_args);

    let builder = tauri::Builder::default()
        .manage(DesktopState::default())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            show_and_focus_main_window(app);
            if let Some(project_id) = daemon::extract_project_arg(&argv) {
                navigate_to_project_in_window(app, &project_id);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            desktop_open_external,
            desktop_open_in_browser,
            desktop_notify,
            desktop_start_dragging,
            desktop_toggle_maximize,
            desktop_set_theme_icon,
            desktop_retry_boot,
            desktop_open_state_dir,
            desktop_check_update,
            desktop_install_update,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            if has_configured_updater(&handle) {
                handle.plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            #[cfg(target_os = "macos")]
            setup_app_menu(&handle)?;
            setup_tray(&handle)?;
            create_main_window(&handle)?;
            if let Some(saved_palette) = read_saved_desktop_palette() {
                let _ = apply_theme_icon(&handle, &saved_palette);
            }
            boot_daemon_and_load(handle, initial_project.clone());
            Ok(())
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("Failed to initialize Pi Studio Desktop");

    app.run(|app_handle, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            show_and_focus_main_window(app_handle);
        }
        RunEvent::ExitRequested { api, .. } => {
            let state = app_handle.state::<DesktopState>();
            if !state.allow_exit.load(Ordering::SeqCst) {
                api.prevent_exit();
                trigger_smart_quit(app_handle.clone(), false);
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_strict_trusted_origin_for_ipc() {
        assert!(is_trusted_webview_url(&Url::parse("tauri://localhost/index.html").unwrap(), None));
        assert!(is_trusted_webview_url(&Url::parse("http://tauri.localhost/index.html").unwrap(), None));
        assert!(is_trusted_webview_url(&Url::parse("http://127.0.0.1:4721/").unwrap(), Some(4721)));
        assert!(is_trusted_webview_url(&Url::parse("http://localhost:4721/settings").unwrap(), Some(4721)));
        // Live Preview runs on a different loopback port and must NEVER get Tauri IPC access
        assert!(!is_trusted_webview_url(&Url::parse("http://127.0.0.1:5173/").unwrap(), Some(4721)));
        assert!(!is_trusted_webview_url(&Url::parse("https://evil.example/").unwrap(), Some(4721)));
        assert!(!is_trusted_webview_url(&Url::parse("file:///etc/passwd").unwrap(), Some(4721)));
    }

    #[test]
    fn allows_live_preview_iframe_navigation_without_external_leaks() {
        assert!(is_allowed_webview_navigation(
            &Url::parse("http://127.0.0.1:4721/").unwrap(),
            Some(4721),
            Some(58231),
        ));
        assert!(is_allowed_webview_navigation(
            &Url::parse("http://127.0.0.1:58231/__pi_preview_boot__?__pi_preview_token=abc").unwrap(),
            Some(4721),
            Some(58231),
        ));
        assert!(is_allowed_webview_navigation(
            &Url::parse("about:blank").unwrap(),
            Some(4721),
            Some(58231),
        ));
        // /guide.html and external sites must open in system browser
        assert!(!is_allowed_webview_navigation(
            &Url::parse("http://127.0.0.1:4721/guide.html").unwrap(),
            Some(4721),
            Some(58231),
        ));
        assert!(!is_allowed_webview_navigation(
            &Url::parse("https://github.com/LovelyYuumi/pi-web").unwrap(),
            Some(4721),
            Some(58231),
        ));
        // Random other local ports remain blocked
        assert!(!is_allowed_webview_navigation(
            &Url::parse("http://127.0.0.1:9999/").unwrap(),
            Some(4721),
            Some(58231),
        ));
    }

    #[test]
    fn rejects_unsafe_external_schemes() {
        assert!(is_safe_external_url("https://github.com/LovelyYuumi/pi-web"));
        assert!(is_safe_external_url("http://127.0.0.1:4721/guide.html"));
        assert!(!is_safe_external_url("file:///Applications/Calculator.app"));
        assert!(!is_safe_external_url("javascript:alert(1)"));
        assert!(!is_safe_external_url("smb://evil/share"));
    }

    #[test]
    fn grants_remote_loopback_acl_for_all_desktop_bridge_commands() {
        let cap_raw = include_str!("../capabilities/default.json");
        let cap: serde_json::Value = serde_json::from_str(cap_raw).expect("valid default capability");
        let perms = cap["permissions"]
            .as_array()
            .expect("permissions array")
            .iter()
            .filter_map(|v| v.as_str())
            .collect::<Vec<_>>();
        assert!(perms.contains(&"allow-desktop-bridge"));

        let remote_urls = cap["remote"]["urls"]
            .as_array()
            .expect("remote urls")
            .iter()
            .filter_map(|v| v.as_str())
            .collect::<Vec<_>>();
        assert!(remote_urls.contains(&"http://127.0.0.1:*"));
        assert!(remote_urls.contains(&"http://localhost:*"));

        let perm_raw = include_str!("../permissions/desktop-bridge.toml");
        for cmd in [
            "desktop_open_external",
            "desktop_open_in_browser",
            "desktop_notify",
            "desktop_start_dragging",
            "desktop_toggle_maximize",
            "desktop_set_theme_icon",
            "desktop_retry_boot",
            "desktop_open_state_dir",
            "desktop_check_update",
            "desktop_install_update",
        ] {
            assert!(
                perm_raw.contains(&format!("\"{cmd}\"")),
                "permissions/desktop-bridge.toml missing command {cmd}"
            );
        }
    }

    #[test]
    fn embeds_valid_png_icons_for_all_twelve_theme_palettes() {
        for palette in [
            "jade", "blueprint", "prism", "forge", "aurora", "sakura", "astral", "eclipse", "abyss", "xuan",
            "fizz", "honey",
        ] {
            let (canonical, bytes) = theme_icon_bytes(palette).expect("embedded theme icon");
            assert_eq!(canonical, palette);
            assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"), "{palette} must be a valid PNG");
        }
        assert!(theme_icon_bytes("unknown-theme").is_none());
    }
}

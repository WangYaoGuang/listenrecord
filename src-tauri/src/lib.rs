//! 听记 ListenRecord 桌面端入口：插件注册、IPC 命令、托盘、单实例与窗口生命周期。

pub mod commands;
mod error;
pub mod state;
pub mod whisper;

use commands::{
    app_version, export_recording, get_app_data_dir, list_audio_devices,
    migrate_from_localstorage, pause_system_audio_capture, read_text_file,
    resume_system_audio_capture, start_system_audio_capture, stop_system_audio_capture,
    whisper_download_model, whisper_get_status, whisper_load_model, whisper_transcribe_file,
    whisper_transcribe_pcm16, whisper_transcribe_wav, whisper_unload_model, write_text_file,
};
use state::AppState;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WindowEvent};

/// Tauri 应用主入口，由 `main.rs` 调用。
pub fn run() {
    tauri::Builder::default()
        // P0/P1 插件：对话框、文件系统、开机自启、单实例
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        // 自动更新插件仅预留依赖与设置页入口，本期不注册、不启用。
        .setup(|app| {
            // R14：取不到私有数据目录就终止启动，绝不退化到当前工作目录写用户数据。
            let data_dir = app.path().app_data_dir().map_err(|error| {
                std::io::Error::new(
                    std::io::ErrorKind::Other,
                    format!("无法定位应用数据目录：{}", error),
                )
            })?;
            std::fs::create_dir_all(&data_dir)?;
            app.manage(AppState::new(data_dir));
            build_tray(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            get_app_data_dir,
            write_text_file,
            read_text_file,
            export_recording,
            list_audio_devices,
            start_system_audio_capture,
            stop_system_audio_capture,
            pause_system_audio_capture,
            resume_system_audio_capture,
            migrate_from_localstorage,
            // whisper-rs 本地离线转写（7 个新增命令；既有 9 个命令语义不变）
            whisper_get_status,
            whisper_load_model,
            whisper_unload_model,
            whisper_download_model,
            whisper_transcribe_wav,
            whisper_transcribe_file,
            whisper_transcribe_pcm16,
        ])
        .on_window_event(|window, event| {
            // 关闭按钮最小化到托盘；托盘菜单「退出听记」才是真正退出。
            // R13：只对主窗口生效，未来新增的日志/面板窗口应能正常关闭。
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("听记 ListenRecord 桌面端启动失败");
}

/// 构建系统托盘：显示/隐藏、打开听记工作台、退出。
fn build_tray(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "show_hide", "显示 / 隐藏听记", true, None::<&str>)?;
    let start_item = MenuItem::with_id(app, "start_record", "打开听记工作台", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出听记", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &start_item, &quit_item])?;
    let icon = app
        .default_window_icon()
        .expect("应用图标缺失，请检查 src-tauri/icons")
        .clone();

    TrayIconBuilder::with_id("listenrecord-tray")
        .icon(icon)
        .menu(&menu)
        .tooltip("听记 ListenRecord · 边听，边记")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show_hide" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            "start_record" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                    let _ = app.emit("navigate", "recorder");
                }
            }
            "quit" => {
                // 退出前先回收系统声音采集子进程并按实际长度补 WAV 头，避免孤儿进程继续写盘。
                let _ = stop_system_audio_capture(app.clone());
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    if window.is_visible().unwrap_or(false) {
                        let _ = window.hide();
                    } else {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}

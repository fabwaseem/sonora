mod backend;
mod dictation;
mod llm;

use backend::BackendState;
use dictation::CloseToTray;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, RunEvent, WindowEvent,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(BackendState::default())
        .manage(CloseToTray::default())
        .invoke_handler(tauri::generate_handler![
            backend::get_runtime_status,
            backend::check_online,
            backend::run_setup,
            backend::reset_setup,
            backend::start_backend,
            backend::stop_backend,
            backend::open_models_folder,
            backend::open_downloads_folder,
            backend::save_download_file,
            backend::download_model,
            dictation::dictation_focus_info,
            dictation::dictation_foreground_app,
            dictation::dictation_read_focused_text,
            dictation::dictation_asr_dictate,
            dictation::dictation_inject_text,
            dictation::dictation_send_hotkey,
            dictation::dictation_foreground_monitor,
            dictation::dictation_show_overlay,
            dictation::dictation_hide_overlay,
            dictation::dictation_show_mic,
            dictation::dictation_hide_mic,
            dictation::dictation_get_autostart,
            dictation::dictation_set_autostart,
            dictation::dictation_set_close_to_tray,
            llm::llm_http_proxy,
        ])
        .setup(|app| {
            backend::cleanup_legacy_install_files(app.handle());

            let show_i = MenuItem::with_id(app, "show", "Open Sonora", true, None::<&str>)?;
            let dictate_i =
                MenuItem::with_id(app, "dictate", "Start / stop dictation", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &dictate_i, &quit_i])?;

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("Sonora")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                    "dictate" => {
                        let _ = app.emit("dictation://toggle", ());
                    }
                    "quit" => {
                        if let Some(state) = app.try_state::<BackendState>() {
                            backend::force_stop(&state);
                        }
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
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            match event {
                WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                    let hide = window
                        .try_state::<CloseToTray>()
                        .map(|s| s.0.load(std::sync::atomic::Ordering::Relaxed))
                        .unwrap_or(true);
                    if hide {
                        api.prevent_close();
                        let _ = window.hide();
                        return;
                    }
                    if let Some(state) = window.try_state::<BackendState>() {
                        backend::force_stop(&state);
                    }
                }
                WindowEvent::Destroyed if window.label() == "main" => {
                    if let Some(state) = window.try_state::<BackendState>() {
                        backend::force_stop(&state);
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { .. } | RunEvent::Exit => {
            if let Some(state) = app_handle.try_state::<BackendState>() {
                backend::force_stop(&state);
            }
        }
        _ => {}
    });
}

mod backend;
mod dictation;

use backend::BackendState;
use dictation::CloseToTray;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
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
            dictation::dictation_inject_text,
            dictation::dictation_foreground_monitor,
            dictation::dictation_show_overlay,
            dictation::dictation_hide_overlay,
            dictation::dictation_set_close_to_tray,
        ])
        .setup(|app| {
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
                            if let Ok(mut guard) = state.child.lock() {
                                if let Some(mut child) = guard.take() {
                                    let _ = child.kill();
                                    let _ = child.wait();
                                }
                            }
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
                        .map(|s| {
                            s.0.load(std::sync::atomic::Ordering::Relaxed)
                        })
                        .unwrap_or(true);
                    if hide {
                        api.prevent_close();
                        let _ = window.hide();
                        return;
                    }
                    if let Some(state) = window.try_state::<BackendState>() {
                        if let Ok(mut guard) = state.child.lock() {
                            if let Some(mut child) = guard.take() {
                                let _ = child.kill();
                                let _ = child.wait();
                            }
                        }
                    }
                }
                WindowEvent::Destroyed if window.label() == "main" => {
                    if let Some(state) = window.try_state::<BackendState>() {
                        if let Ok(mut guard) = state.child.lock() {
                            if let Some(mut child) = guard.take() {
                                let _ = child.kill();
                                let _ = child.wait();
                            }
                        }
                    }
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

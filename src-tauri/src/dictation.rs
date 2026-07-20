//! Global dictation helpers: text focus check, Unicode inject, monitor geometry.

use serde::Serialize;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

#[cfg(windows)]
mod win {
    use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE,
    };
    use windows::Win32::System::Ole::CF_UNICODETEXT;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
        KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, VIRTUAL_KEY, VK_CONTROL, VK_MENU, VK_SHIFT, VK_V,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId,
        IsWindowVisible, SendMessageW, GUITHREADINFO, WM_GETTEXTLENGTH,
    };

    fn class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 256];
        let n = unsafe { GetClassNameW(hwnd, &mut buf) } as usize;
        String::from_utf16_lossy(&buf[..n])
    }

    pub fn has_text_focus() -> bool {
        let fg = unsafe { GetForegroundWindow() };
        if fg.0.is_null() || !unsafe { IsWindowVisible(fg) }.as_bool() {
            return false;
        }

        let mut info = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        let tid = unsafe { GetWindowThreadProcessId(fg, None) };
        let ok = unsafe { GetGUIThreadInfo(tid, &mut info) }.is_ok();
        let focus = if ok && !info.hwndFocus.0.is_null() {
            info.hwndFocus
        } else {
            fg
        };

        let cls = class_name(focus).to_lowercase();
        // Classic Win32 / common frameworks
        if cls.contains("edit")
            || cls.contains("richedit")
            || cls.contains("textinput")
            || cls.contains("autofill")
            || cls == "chrome_renderwidgethosthwnd"
            || cls.contains("scintilla")
            || cls.contains("notepad")
        {
            return true;
        }

        // Many apps keep caret in a child Edit; walk a light heuristic via WM_GETTEXTLENGTH
        // on focus — non-zero max length often means text control.
        let len = unsafe {
            SendMessageW(focus, WM_GETTEXTLENGTH, Some(WPARAM(0)), Some(LPARAM(0)))
        };
        // len >= 0 always for Edit; for non-edit often 0. Allow 0-length empty fields too
        // by checking class patterns above. Fallback: if hwndFocus differs from fg, assume
        // a focused control exists (browser/Electron).
        if focus.0 != fg.0 {
            return true;
        }

        // Last resort: allow if foreground is a normal visible window (user asked for
        // "any input" — browsers don't expose Edit class). Prefer allowing + inject fail
        // soft over blocking Chrome/Edge.
        let fg_cls = class_name(fg).to_lowercase();
        !fg_cls.contains("shell_traywnd")
            && !fg_cls.contains("progman")
            && !fg_cls.contains("workerw")
            && len.0 >= 0
            && !fg_cls.is_empty()
    }

    pub fn monitor_work_area_for_foreground() -> Option<(i32, i32, u32, u32)> {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.0.is_null() {
            return None;
        }
        let mon = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if unsafe { GetMonitorInfoW(mon, &mut mi) }.as_bool() {
            let r: RECT = mi.rcWork;
            let w = (r.right - r.left).max(0) as u32;
            let h = (r.bottom - r.top).max(0) as u32;
            Some((r.left, r.top, w, h))
        } else {
            None
        }
    }

    fn release_stuck_modifiers() {
        // Hold-to-talk leaves Ctrl/Shift/Alt physically down; that poisons Ctrl+V.
        const KEYS: [VIRTUAL_KEY; 3] = [VK_CONTROL, VK_SHIFT, VK_MENU];
        unsafe {
            for vk in KEYS {
                let state = GetAsyncKeyState(vk.0 as i32);
                if state as u16 & 0x8000 != 0 {
                    let up = INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: vk,
                                wScan: 0,
                                dwFlags: KEYEVENTF_KEYUP,
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    };
                    let _ = SendInput(&[up], std::mem::size_of::<INPUT>() as i32);
                }
            }
        }
    }

    fn send_unicode_char(ch: u16, key_up: bool) {
        let mut input = INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(0),
                    wScan: ch,
                    dwFlags: if key_up {
                        KEYEVENTF_UNICODE | KEYEVENTF_KEYUP
                    } else {
                        KEYEVENTF_UNICODE
                    },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        unsafe {
            let _ = SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
        }
        // silence unused mut warning path
        let _ = &mut input;
    }

    pub fn inject_unicode(text: &str) -> Result<(), String> {
        release_stuck_modifiers();
        for ch in text.encode_utf16() {
            if ch == 0 {
                continue;
            }
            // Newlines as Enter
            if ch == 0x000A {
                // VK_RETURN
                let down = INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VIRTUAL_KEY(0x0D),
                            wScan: 0,
                            dwFlags: Default::default(),
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                };
                let mut up = down;
                unsafe {
                    up.Anonymous.ki.dwFlags = KEYEVENTF_KEYUP;
                    let _ = SendInput(&[down, up], std::mem::size_of::<INPUT>() as i32);
                }
                continue;
            }
            send_unicode_char(ch, false);
            send_unicode_char(ch, true);
        }
        Ok(())
    }

    /// Clipboard + Ctrl+V — more reliable for long strings / elevated edge cases.
    pub fn inject_via_clipboard(text: &str) -> Result<(), String> {
        release_stuck_modifiers();
        unsafe {
            if OpenClipboard(None).is_err() {
                return Err("Could not open clipboard".into());
            }
            let _ = EmptyClipboard();

            let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes = wide.len() * 2;
            let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes)
                .map_err(|e| format!("GlobalAlloc: {e}"))?;
            let ptr = GlobalLock(hmem) as *mut u16;
            if ptr.is_null() {
                let _ = CloseClipboard();
                return Err("GlobalLock failed".into());
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            let _ = GlobalUnlock(hmem);
            if SetClipboardData(CF_UNICODETEXT.0 as u32, Some(windows::Win32::Foundation::HANDLE(hmem.0)))
                .is_err()
            {
                let _ = CloseClipboard();
                return Err("SetClipboardData failed".into());
            }
            let _ = CloseClipboard();

            // Ctrl+V
            let mut inputs = [
                INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_CONTROL,
                            wScan: 0,
                            dwFlags: Default::default(),
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                },
                INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_V,
                            wScan: 0,
                            dwFlags: Default::default(),
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                },
                INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_V,
                            wScan: 0,
                            dwFlags: KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                },
                INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_CONTROL,
                            wScan: 0,
                            dwFlags: KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                },
            ];
            let _ = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
            let _ = &mut inputs;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorWorkArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusInfo {
    pub has_text_focus: bool,
}

#[tauri::command]
pub fn dictation_focus_info() -> FocusInfo {
    #[cfg(windows)]
    {
        FocusInfo {
            has_text_focus: win::has_text_focus(),
        }
    }
    #[cfg(not(windows))]
    {
        FocusInfo {
            has_text_focus: true,
        }
    }
}

#[tauri::command]
pub fn dictation_inject_text(text: String, method: Option<String>) -> Result<(), String> {
    if text.is_empty() {
        return Ok(());
    }
    let method = method.unwrap_or_else(|| "auto".into());
    #[cfg(windows)]
    {
        match method.as_str() {
            "clipboard" => win::inject_via_clipboard(&text),
            "unicode" => win::inject_unicode(&text),
            _ => {
                // Short → unicode typing; longer → clipboard paste for speed
                if text.chars().count() <= 24 {
                    win::inject_unicode(&text).or_else(|_| win::inject_via_clipboard(&text))
                } else {
                    win::inject_via_clipboard(&text).or_else(|_| win::inject_unicode(&text))
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = method;
        Err("Dictation inject is only supported on Windows".into())
    }
}

#[tauri::command]
pub fn dictation_foreground_monitor() -> Option<MonitorWorkArea> {
    #[cfg(windows)]
    {
        win::monitor_work_area_for_foreground().map(|(x, y, width, height)| MonitorWorkArea {
            x,
            y,
            width,
            height,
        })
    }
    #[cfg(not(windows))]
    {
        None
    }
}

const OVERLAY_LABEL: &str = "dictation-overlay";

pub struct CloseToTray(pub std::sync::atomic::AtomicBool);

impl Default for CloseToTray {
    fn default() -> Self {
        Self(std::sync::atomic::AtomicBool::new(true))
    }
}

#[tauri::command]
pub async fn dictation_show_overlay(app: AppHandle) -> Result<(), String> {
    let area = dictation_foreground_monitor().unwrap_or(MonitorWorkArea {
        x: 0,
        y: 0,
        width: 1280,
        height: 800,
    });

    let overlay_w = 380u32;
    let overlay_h = 96u32;
    let x = area.x + ((area.width.saturating_sub(overlay_w)) as i32) / 2;
    let y = area.y + (area.height as i32) - (overlay_h as i32) - 40;

    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = win.set_position(PhysicalPosition::new(x, y));
        let _ = win.set_size(PhysicalSize::new(overlay_w, overlay_h));
        let _ = win.show();
        return Ok(());
    }

    let url = WebviewUrl::App("overlay.html".into());
    let window = WebviewWindowBuilder::new(&app, OVERLAY_LABEL, url)
        .title("Sonora Dictation")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(true)
        .shadow(false)
        .inner_size(overlay_w as f64, overlay_h as f64)
        .build()
        .map_err(|e| e.to_string())?;

    let _ = window.set_position(PhysicalPosition::new(x, y));
    // Click-through so focus stays on the target input
    let _ = window.set_ignore_cursor_events(true);
    Ok(())
}

#[tauri::command]
pub async fn dictation_hide_overlay(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
pub fn dictation_set_close_to_tray(state: tauri::State<'_, CloseToTray>, enabled: bool) {
    state
        .0
        .store(enabled, std::sync::atomic::Ordering::Relaxed);
}

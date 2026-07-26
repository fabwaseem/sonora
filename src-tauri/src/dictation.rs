//! Global dictation helpers: focus, inject (UIA → SendInput/clipboard), overlay, mic, autostart.

use serde::Serialize;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};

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
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
        KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, VIRTUAL_KEY, VK_BACK, VK_CONTROL,
        VK_DELETE, VK_DOWN, VK_END, VK_HOME, VK_LEFT, VK_MENU, VK_NEXT, VK_PRIOR,
        VK_RETURN, VK_RIGHT, VK_SHIFT, VK_TAB, VK_UP, VK_V,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetWindowTextW,
        GetWindowThreadProcessId, IsWindowVisible, SendMessageW, GUITHREADINFO, WM_GETTEXTLENGTH,
    };

    fn class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 256];
        let n = unsafe { GetClassNameW(hwnd, &mut buf) } as usize;
        String::from_utf16_lossy(&buf[..n])
    }

    fn window_title(hwnd: HWND) -> String {
        let mut buf = [0u16; 512];
        let n = unsafe { GetWindowTextW(hwnd, &mut buf) } as usize;
        String::from_utf16_lossy(&buf[..n])
    }

    pub fn foreground_app() -> (String, String) {
        let fg = unsafe { GetForegroundWindow() };
        if fg.0.is_null() {
            return (String::new(), String::new());
        }
        let title = window_title(fg);
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(fg, Some(&mut pid)) };
        let exe = if pid == 0 {
            String::new()
        } else {
            unsafe {
                match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                    Ok(handle) => {
                        let mut buf = [0u16; 512];
                        let mut size = buf.len() as u32;
                        let ok = QueryFullProcessImageNameW(
                            handle,
                            windows::Win32::System::Threading::PROCESS_NAME_FORMAT(0),
                            windows::core::PWSTR(buf.as_mut_ptr()),
                            &mut size,
                        );
                        let _ = windows::Win32::Foundation::CloseHandle(handle);
                        if ok.is_ok() {
                            let path = String::from_utf16_lossy(&buf[..size as usize]);
                            path.rsplit(['\\', '/'])
                                .next()
                                .unwrap_or("")
                                .to_string()
                        } else {
                            String::new()
                        }
                    }
                    Err(_) => String::new(),
                }
            }
        };
        (exe, title)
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

        let len = unsafe {
            SendMessageW(focus, WM_GETTEXTLENGTH, Some(WPARAM(0)), Some(LPARAM(0)))
        };
        if focus.0 != fg.0 {
            return true;
        }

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
        let input = INPUT {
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
    }

    fn vk_named(name: &str) -> Option<VIRTUAL_KEY> {
        match name {
            "ctrl" | "control" => Some(VK_CONTROL),
            "shift" => Some(VK_SHIFT),
            "alt" | "menu" => Some(VK_MENU),
            "enter" | "return" => Some(VK_RETURN),
            "tab" => Some(VK_TAB),
            "backspace" | "back" => Some(VK_BACK),
            "delete" | "del" => Some(VK_DELETE),
            "left" => Some(VK_LEFT),
            "right" => Some(VK_RIGHT),
            "up" => Some(VK_UP),
            "down" => Some(VK_DOWN),
            "home" => Some(VK_HOME),
            "end" => Some(VK_END),
            "pageup" | "prior" => Some(VK_PRIOR),
            "pagedown" | "next" | "pgdn" => Some(VK_NEXT),
            "space" => Some(VIRTUAL_KEY(0x20)),
            "escape" | "esc" => Some(VIRTUAL_KEY(0x1B)),
            s if s.len() == 1 => {
                let c = s.chars().next()?.to_ascii_uppercase();
                if c.is_ascii_alphabetic() {
                    Some(VIRTUAL_KEY(c as u16))
                } else if c.is_ascii_digit() {
                    Some(VIRTUAL_KEY(c as u16))
                } else {
                    None
                }
            }
            _ => None,
        }
    }

    fn key_event(vk: VIRTUAL_KEY, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: if up {
                        KEYEVENTF_KEYUP
                    } else {
                        Default::default()
                    },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    /// Send a chord like `ctrl+shift+left` or a sequence joined later by the caller.
    pub fn send_hotkey(chord: &str) -> Result<(), String> {
        let chord = chord.trim().to_lowercase();
        if chord.is_empty() {
            return Ok(());
        }
        release_stuck_modifiers();
        let parts: Vec<&str> = chord.split('+').map(str::trim).filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            return Ok(());
        }
        let mut vks: Vec<VIRTUAL_KEY> = Vec::with_capacity(parts.len());
        for p in &parts {
            let vk = vk_named(p).ok_or_else(|| format!("Unknown key in chord: {p}"))?;
            vks.push(vk);
        }
        // Press modifiers then key; release in reverse.
        let mut events: Vec<INPUT> = Vec::with_capacity(vks.len() * 2);
        for vk in &vks {
            events.push(key_event(*vk, false));
        }
        for vk in vks.iter().rev() {
            events.push(key_event(*vk, true));
        }
        unsafe {
            let sent = SendInput(&events, std::mem::size_of::<INPUT>() as i32);
            if sent == 0 {
                return Err("SendInput failed for hotkey".into());
            }
        }
        Ok(())
    }

    pub fn inject_unicode(text: &str) -> Result<(), String> {
        release_stuck_modifiers();
        for ch in text.encode_utf16() {
            if ch == 0 {
                continue;
            }
            if ch == 0x000A {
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
            if SetClipboardData(
                CF_UNICODETEXT.0 as u32,
                Some(windows::Win32::Foundation::HANDLE(hmem.0)),
            )
            .is_err()
            {
                let _ = CloseClipboard();
                return Err("SetClipboardData failed".into());
            }
            let _ = CloseClipboard();

            let inputs = [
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
        }
        Ok(())
    }

    /// Read the focused control's text via UIA ValuePattern (for auto-learn).
    pub fn read_focused_text() -> Result<String, String> {
        use windows::core::Interface;
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
        };
        use windows::Win32::UI::Accessibility::{
            CUIAutomation, IUIAutomation, IUIAutomationValuePattern, UIA_ValuePatternId,
        };

        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_ALL)
                    .map_err(|e| format!("UIA init failed: {e}"))?;
            let element = automation
                .GetFocusedElement()
                .map_err(|e| format!("No focused UIA element: {e}"))?;

            let pattern = element
                .GetCurrentPattern(UIA_ValuePatternId)
                .map_err(|_| "Focused control has no ValuePattern".to_string())?;
            let value: IUIAutomationValuePattern = pattern
                .cast()
                .map_err(|_| "ValuePattern cast failed".to_string())?;
            let current = value
                .CurrentValue()
                .map(|b| b.to_string())
                .unwrap_or_default();
            Ok(current)
        }
    }

    /// Append via UI Automation ValuePattern when the focused control supports it.
    pub fn inject_via_uia(text: &str) -> Result<(), String> {
        use windows::core::{BSTR, Interface};
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
        };
        use windows::Win32::UI::Accessibility::{
            CUIAutomation, IUIAutomation, IUIAutomationValuePattern, UIA_ValuePatternId,
        };

        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_ALL)
                    .map_err(|e| format!("UIA init failed: {e}"))?;
            let element = automation
                .GetFocusedElement()
                .map_err(|e| format!("No focused UIA element: {e}"))?;

            let pattern = element
                .GetCurrentPattern(UIA_ValuePatternId)
                .map_err(|_| "Focused control has no ValuePattern".to_string())?;
            let value: IUIAutomationValuePattern = pattern
                .cast()
                .map_err(|_| "ValuePattern cast failed".to_string())?;

            if value
                .CurrentIsReadOnly()
                .map(|b| b.as_bool())
                .unwrap_or(true)
            {
                return Err("Focused control is read-only".into());
            }

            let current = value
                .CurrentValue()
                .map(|b| b.to_string())
                .unwrap_or_default();
            let next = format!("{current}{text}");
            value
                .SetValue(&BSTR::from(next.as_str()))
                .map_err(|e| format!("UIA SetValue failed: {e}"))?;
            Ok(())
        }
    }

    pub fn set_autostart(enabled: bool) -> Result<(), String> {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::w;
        use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
        use windows::Win32::System::Registry::{
            RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY_CURRENT_USER,
            KEY_SET_VALUE, KEY_WRITE, REG_SZ,
        };

        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let value_name = w!("Sonora");

        unsafe {
            let mut hkey = Default::default();
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run"),
                Some(0),
                KEY_WRITE | KEY_SET_VALUE,
                &mut hkey,
            )
            .ok()
            .map_err(|e| format!("RegOpenKeyEx: {e}"))?;

            let result = if enabled {
                let wide: Vec<u16> = OsStrExt::encode_wide(exe.as_os_str())
                    .chain(std::iter::once(0))
                    .collect();
                let byte_len = (wide.len() * 2) as u32;
                RegSetValueExW(
                    hkey,
                    value_name,
                    Some(0),
                    REG_SZ,
                    Some(std::slice::from_raw_parts(
                        wide.as_ptr() as *const u8,
                        byte_len as usize,
                    )),
                )
                .ok()
                .map_err(|e| format!("RegSetValueEx: {e}"))
            } else {
                let status = RegDeleteValueW(hkey, value_name);
                if status == ERROR_SUCCESS || status == ERROR_FILE_NOT_FOUND {
                    Ok(())
                } else {
                    Err(format!("RegDeleteValue: {status:?}"))
                }
            };
            let _ = RegCloseKey(hkey);
            result
        }
    }

    pub fn get_autostart() -> bool {
        use windows::core::w;
        use windows::Win32::System::Registry::{
            RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, KEY_READ, REG_SZ,
        };

        unsafe {
            let mut hkey = Default::default();
            if RegOpenKeyExW(
                HKEY_CURRENT_USER,
                w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run"),
                Some(0),
                KEY_READ,
                &mut hkey,
            )
            .ok()
            .is_err()
            {
                return false;
            }
            let mut ty = REG_SZ;
            let mut size = 0u32;
            let exists = RegQueryValueExW(
                hkey,
                w!("Sonora"),
                None,
                Some(&mut ty),
                None,
                Some(&mut size),
            )
            .ok()
            .is_ok()
                && size > 0;
            let _ = RegCloseKey(hkey);
            exists
        }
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundApp {
    pub exe: String,
    pub title: String,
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
pub fn dictation_foreground_app() -> ForegroundApp {
    #[cfg(windows)]
    {
        let (exe, title) = win::foreground_app();
        ForegroundApp { exe, title }
    }
    #[cfg(not(windows))]
    {
        ForegroundApp {
            exe: String::new(),
            title: String::new(),
        }
    }
}

#[tauri::command]
pub fn dictation_read_focused_text() -> Result<String, String> {
    #[cfg(windows)]
    {
        win::read_focused_text()
    }
    #[cfg(not(windows))]
    {
        Err("Focused text read is only supported on Windows".into())
    }
}

/// POST a WAV clip to `/api/asr/dictate` from Rust.
/// Avoids WebView2 FormData/fetch TypeErrors that break the floating overlay.
#[tauri::command]
pub async fn dictation_asr_dictate(
    backend_url: String,
    wav_bytes: Vec<u8>,
    language: Option<String>,
    prompt: Option<String>,
    silero_vad: Option<bool>,
    denoise: Option<bool>,
    language_hints: Option<String>,
) -> Result<serde_json::Value, String> {
    if wav_bytes.is_empty() {
        return Err("Empty audio clip".into());
    }
    let base = backend_url.trim_end_matches('/');
    let url = format!("{base}/api/asr/dictate");

    let file = reqwest::multipart::Part::bytes(wav_bytes)
        .file_name("dictate.wav")
        .mime_str("audio/wav")
        .map_err(|e| format!("multipart file: {e}"))?;

    let mut form = reqwest::multipart::Form::new().part("file", file);
    if let Some(lang) = language.as_deref().filter(|s| !s.is_empty()) {
        form = form.text("language", lang.to_string());
    }
    if let Some(p) = prompt.as_deref().filter(|s| !s.is_empty()) {
        form = form.text("prompt", p.to_string());
    }
    if let Some(hints) = language_hints.as_deref().filter(|s| !s.is_empty()) {
        form = form.text("language_hints", hints.to_string());
    }
    form = form.text(
        "silero_vad",
        if silero_vad.unwrap_or(true) {
            "true"
        } else {
            "false"
        },
    );
    form = form.text(
        "denoise",
        if denoise.unwrap_or(false) {
            "true"
        } else {
            "false"
        },
    );

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("http client: {e}"))?;

    let res = client
        .post(&url)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("Can't reach speech backend ({e})"))?;

    let status = res.status();
    let body = res
        .text()
        .await
        .map_err(|e| format!("read dictate response: {e}"))?;

    if !status.is_success() {
        let detail = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| {
                v.get("detail")
                    .and_then(|d| d.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| body.chars().take(200).collect());
        return Err(if detail.is_empty() {
            format!("Dictate failed ({status})")
        } else {
            detail
        });
    }

    serde_json::from_str(&body).map_err(|e| format!("invalid dictate JSON: {e}"))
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
            "uia" => win::inject_via_uia(&text)
                .or_else(|_| win::inject_unicode(&text))
                .or_else(|_| win::inject_via_clipboard(&text)),
            _ => {
                // Auto: UIA ValuePattern first, then unicode / clipboard.
                if win::inject_via_uia(&text).is_ok() {
                    return Ok(());
                }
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

/// Send an editor hotkey chord (`ctrl+z`, `ctrl+shift+up`, `backspace`, …).
#[tauri::command]
pub fn dictation_send_hotkey(chord: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        win::send_hotkey(&chord)
    }
    #[cfg(not(windows))]
    {
        let _ = chord;
        Err("Dictation hotkeys are only supported on Windows".into())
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

#[tauri::command]
pub fn dictation_get_autostart() -> bool {
    #[cfg(windows)]
    {
        win::get_autostart()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[tauri::command]
pub fn dictation_set_autostart(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        win::set_autostart(enabled)
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("Autostart is only supported on Windows".into())
    }
}

const OVERLAY_LABEL: &str = "dictation-overlay";
const MIC_LABEL: &str = "dictation-mic";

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
    let builder = WebviewWindowBuilder::new(&app, OVERLAY_LABEL, url)
        .title("Sonora Dictation")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(true)
        .shadow(false)
        .inner_size(overlay_w as f64, overlay_h as f64);

    #[allow(unused_mut)]
    let mut builder = builder;
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        builder = builder.background_color(tauri::window::Color(0, 0, 0, 0));
    }

    let window = builder.build().map_err(|e| e.to_string())?;

    let _ = window.set_position(PhysicalPosition::new(x, y));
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
pub async fn dictation_show_mic(app: AppHandle) -> Result<(), String> {
    let area = dictation_foreground_monitor().unwrap_or(MonitorWorkArea {
        x: 0,
        y: 0,
        width: 1280,
        height: 800,
    });
    let mic_w = 56u32;
    let mic_h = 56u32;
    let x = area.x + (area.width as i32) - (mic_w as i32) - 28;
    let y = area.y + (area.height as i32) - (mic_h as i32) - 120;

    // Reuse a single window — never spawn a second FAB.
    if let Some(win) = app.get_webview_window(MIC_LABEL) {
        let _ = win.show();
        #[cfg(windows)]
        clip_mic_circle(&win, mic_w);
        return Ok(());
    }

    let url = WebviewUrl::App("mic.html".into());
    let builder = WebviewWindowBuilder::new(&app, MIC_LABEL, url)
        .title("Sonora Mic")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(true)
        .shadow(false)
        .inner_size(mic_w as f64, mic_h as f64);

    // Clear the default WebView fill so only the circular FAB is visible.
    #[allow(unused_mut)]
    let mut builder = builder;
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        builder = builder.background_color(tauri::window::Color(0, 0, 0, 0));
    }

    let window = match builder.build() {
        Ok(w) => w,
        Err(e) => {
            // Creation race: another call won — reuse it.
            if let Some(win) = app.get_webview_window(MIC_LABEL) {
                let _ = win.show();
                return Ok(());
            }
            return Err(e.to_string());
        }
    };

    let _ = window.set_position(PhysicalPosition::new(x, y));
    let _ = window.set_ignore_cursor_events(false);
    #[cfg(windows)]
    clip_mic_circle(&window, mic_w);
    Ok(())
}

/// Clip the mic HWND to a circle so Windows can't paint a dark square behind the FAB.
#[cfg(windows)]
fn clip_mic_circle(window: &tauri::WebviewWindow, size_logical: u32) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{CreateEllipticRgn, SetWindowRgn};

    let Ok(raw) = window.hwnd() else {
        return;
    };
    // Tauri's HWND crate version may differ from ours — re-wrap by pointer.
    let hwnd = HWND(raw.0 as *mut core::ffi::c_void);
    let scale = window.scale_factor().unwrap_or(1.0);
    let px = ((size_logical as f64) * scale).round() as i32;
    if px <= 0 {
        return;
    }
    unsafe {
        let rgn = CreateEllipticRgn(0, 0, px, px);
        // SetWindowRgn takes ownership of `rgn`.
        let _ = SetWindowRgn(hwnd, Some(rgn), true);
    }
}

#[tauri::command]
pub async fn dictation_hide_mic(app: AppHandle) -> Result<(), String> {
    // Destroy (don't just hide) so re-enabling never stacks orphans.
    if let Some(win) = app.get_webview_window(MIC_LABEL) {
        let _ = win.close();
    }
    Ok(())
}

#[tauri::command]
pub fn dictation_set_close_to_tray(state: tauri::State<'_, CloseToTray>, enabled: bool) {
    state
        .0
        .store(enabled, std::sync::atomic::Ordering::Relaxed);
}

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Windows Job Object: when this handle is closed (app exit / Drop), every
/// process assigned to the job is terminated — including orphans left behind
/// by `tauri dev` Ctrl+C or a hard crash.
#[cfg(windows)]
struct KillOnCloseJob(windows::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for KillOnCloseJob {}

#[cfg(windows)]
impl Drop for KillOnCloseJob {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[derive(Default)]
pub struct BackendState {
    pub child: Mutex<Option<Child>>,
    pub port: Mutex<u16>,
    #[cfg(windows)]
    job: Mutex<Option<KillOnCloseJob>>,
}

/// Tear down the managed backend (and any orphaned tree on the same port).
pub fn force_stop(state: &BackendState) {
    let port = state.port.lock().ok().map(|p| *p).unwrap_or(8880);

    #[cfg(windows)]
    {
        // Closing the job kills every assigned process (python + children).
        if let Ok(mut job) = state.job.lock() {
            job.take();
        }
    }

    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut child) = guard.take() {
            let pid = child.id();
            kill_process_tree(pid);
            let _ = child.wait();
        }
    }

    // Catch stale servers still bound to the port (previous crashed sessions).
    kill_listeners_on_port(port);
}

fn kill_process_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        configure_command(&mut cmd);
        let _ = cmd
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status();
        std::thread::sleep(std::time::Duration::from_millis(200));
        let _ = Command::new("kill")
            .args(["-KILL", &pid.to_string()])
            .status();
    }
}

/// Force-free `port` if a leftover backend is still listening.
fn kill_listeners_on_port(port: u16) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("netstat");
        configure_command(&mut cmd);
        let out = cmd.args(["-ano"]).output();
        let Ok(out) = out else {
            return;
        };
        let text = String::from_utf8_lossy(&out.stdout);
        let needle = format!(":{port} ");
        let mut pids = std::collections::BTreeSet::new();
        for line in text.lines() {
            let line = line.trim();
            if !line.contains(&needle) || !line.contains("LISTENING") {
                continue;
            }
            if let Some(pid_str) = line.split_whitespace().last() {
                if let Ok(pid) = pid_str.parse::<u32>() {
                    if pid > 0 {
                        pids.insert(pid);
                    }
                }
            }
        }
        for pid in pids {
            kill_process_tree(pid);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("sh")
            .args([
                "-c",
                &format!("fuser -k {port}/tcp 2>/dev/null || true"),
            ])
            .status();
    }
}

#[cfg(windows)]
fn attach_kill_on_close_job(child: &Child) -> Option<KillOnCloseJob> {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    unsafe {
        let job = CreateJobObjectW(None, None).ok()?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            std::ptr::addr_of!(info) as *const _,
            std::mem::size_of_val(&info) as u32,
        )
        .is_err()
        {
            let _ = windows::Win32::Foundation::CloseHandle(job);
            return None;
        }
        let process = HANDLE(child.as_raw_handle() as *mut _);
        if AssignProcessToJobObject(job, process).is_err() {
            let _ = windows::Win32::Foundation::CloseHandle(job);
            return None;
        }
        Some(KillOnCloseJob(job))
    }
}

#[derive(Clone, Serialize)]
pub struct SetupEvent {
    pub r#type: String,
    pub phase: Option<String>,
    pub percent: Option<u32>,
    pub message: Option<String>,
}

fn strip_extended_path(path: PathBuf) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path
    }
}

/// Hide console windows when spawning Python helpers on Windows.
fn configure_command(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd;
}

#[cfg(not(debug_assertions))]
fn read_version(dir: &Path) -> Option<String> {
    std::fs::read_to_string(dir.join("VERSION"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[cfg(not(debug_assertions))]
fn bundled_is_protected(bundled: &Path) -> bool {
    bundled.join(".sonora-protected").is_file()
}

/// True when AppData still has readable backend sources (pre-protect installs).
/// Used so a protected update restages even if `.bundled-version` already matches
/// after a merge-only copy that left orphan `.py` files behind.
#[cfg(not(debug_assertions))]
fn staged_has_legacy_sources(dest: &Path) -> bool {
    if dest.join("studio.py").is_file() {
        return true;
    }
    if dest.join("tools").join("envdetect.py").is_file() {
        return true;
    }
    fn walk(dir: &Path) -> bool {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return false;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if should_preserve_on_restage(&name_str) {
                continue;
            }
            let path = entry.path();
            if path.is_dir() {
                if walk(&path) {
                    return true;
                }
            } else if name_str.ends_with(".py") && name_str != "__init__.py" {
                return true;
            }
        }
        false
    }
    walk(&dest.join("backend"))
}

#[cfg(not(debug_assertions))]
fn needs_runtime_stage(bundled: &Path, dest: &Path) -> bool {
    if !dest.join("backend").is_dir() {
        return true;
    }
    let stamp = dest.join(".bundled-version");
    let bundled_ver = read_version(bundled).unwrap_or_default();
    let staged = std::fs::read_to_string(&stamp)
        .ok()
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if staged != bundled_ver {
        return true;
    }
    // Protected bundle + leftover readable sources from a legacy install.
    bundled_is_protected(bundled) && staged_has_legacy_sources(dest)
}

/// User/local state under AppData that must survive app updates.
#[cfg(not(debug_assertions))]
fn should_preserve_on_restage(name: &str) -> bool {
    matches!(
        name,
        "venv"
            | "venv-chatterbox"
            | "venv-omnivoice"
            | "venv-voxcpm"
            | "venv-qwen"
            | "models"
            | "cache"
            | "uploads"
            | ".uv-cache"
            | "python"
            | ".desktop-ready"
            | ".desktop-env-ready"
            | ".last_engine"
            | "api_access.json"
            | ".bundled-version"
    ) || name.starts_with("venv-")
}

/// Remove previously staged app code so updates cannot leave orphan `.py`
/// sources beside new `.pyd` modules. Preserves venvs, models, cache, uploads,
/// and the managed CPython under `tools/python` (venv home).
#[cfg(not(debug_assertions))]
fn purge_replaceable_runtime(dest: &Path) -> std::io::Result<()> {
    if !dest.is_dir() {
        return Ok(());
    }
    for entry in std::fs::read_dir(dest)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let path = entry.path();
        if name_str == "backend" && path.is_dir() {
            purge_replaceable_dir(&path)?;
            continue;
        }
        if name_str == "tools" && path.is_dir() {
            // Keep tools/python (uv-managed interpreter). Replace the rest
            // (envdetect, etc.) from the bundle.
            purge_replaceable_dir(&path)?;
            continue;
        }
        if should_preserve_on_restage(&name_str) {
            continue;
        }
        remove_path_all(&path)?;
    }
    Ok(())
}

#[cfg(not(debug_assertions))]
fn purge_replaceable_dir(dir: &Path) -> std::io::Result<()> {
    if !dir.is_dir() {
        return Ok(());
    }
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if should_preserve_on_restage(&name_str) {
            continue;
        }
        remove_path_all(&entry.path())?;
    }
    Ok(())
}

#[cfg(not(debug_assertions))]
fn remove_path_all(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else if path.exists() {
        std::fs::remove_file(path)
    } else {
        Ok(())
    }
}

/// Drop readable `.py` leftovers that NSIS updates leave beside `.pyd` modules.
/// Keeps package markers (`__init__.py`) only.
#[cfg(not(debug_assertions))]
fn strip_orphan_python_sources(runtime: &Path) {
    let protected = runtime.join(".sonora-protected").is_file();
    let has_pyd = runtime
        .join("backend")
        .join("cli.cp312-win_amd64.pyd")
        .is_file()
        || runtime
            .join("backend")
            .read_dir()
            .ok()
            .map(|entries| {
                entries.flatten().any(|e| {
                    e.path()
                        .extension()
                        .and_then(|x| x.to_str())
                        .is_some_and(|x| x.eq_ignore_ascii_case("pyd"))
                })
            })
            .unwrap_or(false);
    if !protected && !has_pyd {
        return;
    }

    // Top-level studio.py next to studio*.pyd
    let studio_py = runtime.join("studio.py");
    if studio_py.is_file() {
        let _ = std::fs::remove_file(&studio_py);
    }

    for rel in ["backend", "tools"] {
        strip_py_tree(&runtime.join(rel));
    }
}

#[cfg(not(debug_assertions))]
fn strip_py_tree(dir: &Path) {
    if !dir.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let path = entry.path();
        if should_preserve_on_restage(&name_str) {
            continue;
        }
        if path.is_dir() {
            strip_py_tree(&path);
            continue;
        }
        if name_str.ends_with(".py") && name_str != "__init__.py" {
            let _ = std::fs::remove_file(&path);
        }
    }
}

#[cfg(not(debug_assertions))]
fn stage_runtime(bundled: &Path, dest: &Path) -> std::io::Result<()> {
    // Wipe old app code first (keeps venv/models/tools/python). A plain merge
    // copy would leave legacy `.py` files next to protected `.pyd` modules.
    purge_replaceable_runtime(dest)?;
    copy_dir_selective(bundled, dest)?;
    strip_orphan_python_sources(dest);
    let ver = read_version(bundled).unwrap_or_else(|| "unknown".into());
    std::fs::write(dest.join(".bundled-version"), format!("{ver}\n"))?;
    hide_path(dest);
    Ok(())
}

/// Mark the staged runtime as hidden so casual browsing of AppData is less
/// likely to surface proprietary backend binaries. This is *not* security —
/// anyone who enables "show hidden files" will still see it.
#[cfg(all(windows, not(debug_assertions)))]
fn hide_path(path: &Path) {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM,
        FILE_FLAGS_AND_ATTRIBUTES,
    };

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        let current = GetFileAttributesW(PCWSTR(wide.as_ptr()));
        if current == u32::MAX {
            return;
        }
        let _ = SetFileAttributesW(
            PCWSTR(wide.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(
                current | FILE_ATTRIBUTE_HIDDEN.0 | FILE_ATTRIBUTE_SYSTEM.0,
            ),
        );
    }
}

#[cfg(all(not(windows), not(debug_assertions)))]
fn hide_path(_path: &Path) {}

#[cfg(not(debug_assertions))]
fn should_skip_stage_name(name: &str) -> bool {
    // Do not overwrite local state when copying from the bundled runtime.
    should_preserve_on_restage(name) || name == "__pycache__"
}

#[cfg(not(debug_assertions))]
fn copy_dir_selective(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("{} not found", from.display()),
        ));
    }
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if should_skip_stage_name(&name_str) {
            continue;
        }
        let src = entry.path();
        let dst = to.join(&name);
        if src.is_dir() {
            copy_dir_selective(&src, &dst)?;
        } else {
            if let Some(parent) = dst.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let _ = std::fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

pub fn runtime_dir(app: &AppHandle) -> Result<PathBuf, String> {
    // Dev: <repo>/runtime. Release: resource_dir/runtime (bundled) → AppData.
    #[cfg(debug_assertions)]
    {
        let _ = app;
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let dev = manifest.join("..").join("runtime");
        let canonical = std::fs::canonicalize(&dev).map_err(|e| {
            format!("runtime dir missing at {}: {e}", dev.display())
        })?;
        return Ok(strip_extended_path(canonical));
    }
    #[cfg(not(debug_assertions))]
    {
        let resource = app
            .path()
            .resource_dir()
            .map_err(|e| format!("resource dir: {e}"))?;
        let bundled = resource.join("runtime");
        if bundled.is_dir() {
            let data = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("app data: {e}"))?;
            let dest = data.join("runtime");
            if needs_runtime_stage(&bundled, &dest) {
                stage_runtime(&bundled, &dest)
                    .map_err(|e| format!("failed to stage runtime: {e}"))?;
            }
            return Ok(strip_extended_path(dest));
        }
        Err(format!("bundled runtime missing at {}", bundled.display()))
    }
}

pub fn is_setup_complete(runtime: &Path) -> bool {
    runtime.join("backend").join(".desktop-ready").is_file()
        && venv_python(runtime).is_file()
        && managed_cpython_ok(runtime)
}

pub fn is_env_ready(runtime: &Path) -> bool {
    runtime.join("backend").join(".desktop-env-ready").is_file()
        && venv_python(runtime).is_file()
        && managed_cpython_ok(runtime)
}

pub fn venv_dir(runtime: &Path) -> PathBuf {
    runtime.join("backend").join("venv")
}

pub fn venv_python(runtime: &Path) -> PathBuf {
    if cfg!(windows) {
        venv_dir(runtime).join("Scripts").join("python.exe")
    } else {
        venv_dir(runtime).join("bin").join("python")
    }
}

/// uv installs CPython under `runtime/tools/python/...`. The venv's
/// `python.exe` is only a trampoline — if this tree is missing the backend
/// cannot start (seen after a bad update purge).
pub fn managed_cpython_ok(runtime: &Path) -> bool {
    let root = runtime.join("tools").join("python");
    if !root.is_dir() {
        return false;
    }
    fn has_python(dir: &Path, depth: u8) -> bool {
        if depth == 0 {
            return false;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return false;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if path.is_file()
                && (name_str.eq_ignore_ascii_case("python.exe")
                    || name_str == "python"
                    || name_str == "python3")
            {
                return true;
            }
            if path.is_dir() && has_python(&path, depth - 1) {
                return true;
            }
        }
        false
    }
    has_python(&root, 4)
}

/// Decide whether an interrupted install can resume or must be wiped.
///
/// - `continue` — venv/python look usable; rerun setup (idempotent skips).
/// - `fresh` — nothing meaningful started yet.
/// - `repair` — markers or half-built venv without a working python → reset first.
pub fn setup_resume_mode(runtime: &Path) -> &'static str {
    let py_ok = venv_python(runtime).is_file() && managed_cpython_ok(runtime);
    let venv_exists = venv_dir(runtime).is_dir();
    let env_marker = runtime
        .join("backend")
        .join(".desktop-env-ready")
        .is_file();
    let ready_marker = runtime.join("backend").join(".desktop-ready").is_file();

    if py_ok {
        return "continue";
    }
    if env_marker || ready_marker || venv_exists {
        return "repair";
    }
    "fresh"
}

/// Remove incomplete setup artifacts (venv + ready markers). Keeps models/cache.
pub fn wipe_partial_setup(runtime: &Path) -> Result<(), String> {
    let backend = runtime.join("backend");
    for name in [".desktop-ready", ".desktop-env-ready"] {
        let marker = backend.join(name);
        if marker.is_file() {
            std::fs::remove_file(&marker)
                .map_err(|e| format!("failed to remove {}: {e}", marker.display()))?;
        }
    }
    let vd = venv_dir(runtime);
    if vd.exists() {
        std::fs::remove_dir_all(&vd)
            .map_err(|e| format!("failed to remove {}: {e}", vd.display()))?;
    }
    Ok(())
}

pub fn setup_script_path(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    {
        let _ = app;
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("scripts")
            .join("desktop_setup.py");
        let canonical = std::fs::canonicalize(&p)
            .map_err(|e| format!("setup script missing: {e}"))?;
        return Ok(strip_extended_path(canonical));
    }
    #[cfg(not(debug_assertions))]
    {
        let resource = app
            .path()
            .resource_dir()
            .map_err(|e| format!("resource dir: {e}"))?;
        let p = resource.join("scripts").join("desktop_setup.py");
        if p.is_file() {
            return Ok(strip_extended_path(p));
        }
        Err(format!("setup script not found at {}", p.display()))
    }
}

/// Only `desktop_setup.py` is needed at runtime (first-run installer).
/// Older releases bundled the whole repo `scripts/` folder (release.mjs,
/// generate-icons.mjs, protect helpers, …). NSIS updates do not delete
/// removed resources, so purge leftovers on every launch.
#[cfg(not(debug_assertions))]
pub fn cleanup_legacy_install_files(app: &AppHandle) {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(resource) = app.path().resource_dir() {
        // NSIS updates leave old `.py` next to new `.pyd` in the install dir.
        strip_orphan_python_sources(&resource.join("runtime"));
        roots.push(resource);
    }
    if let Ok(data) = app.path().app_data_dir() {
        strip_orphan_python_sources(&data.join("runtime"));
        cleanup_avatar_prompt_files(&data.join("runtime").join("backend").join("voice_avatars"));
        roots.push(data);
    }
    for root in &roots {
        cleanup_scripts_dir(&root.join("scripts"));
        cleanup_avatar_prompt_files(&root.join("runtime").join("backend").join("voice_avatars"));
        cleanup_backend_dev_scripts(&root.join("runtime").join("backend").join("scripts"));
    }
}

#[cfg(not(debug_assertions))]
fn cleanup_avatar_prompt_files(avatars: &Path) {
    if !avatars.is_dir() {
        return;
    }
    let Ok(walker) = std::fs::read_dir(avatars) else {
        return;
    };
    // Drop generation-only metadata at the voice_avatars root.
    let catalog = avatars.join("catalog.json");
    if catalog.is_file() {
        let _ = std::fs::remove_file(&catalog);
    }
    // voice_avatars/<folder>/*.prompt.txt
    for folder in walker.flatten() {
        let path = folder.path();
        if !path.is_dir() {
            if path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(".prompt.txt") || n == "catalog.json")
            {
                let _ = std::fs::remove_file(&path);
            }
            continue;
        }
        let Ok(files) = std::fs::read_dir(&path) else {
            continue;
        };
        for file in files.flatten() {
            let name = file.file_name();
            let name_str = name.to_string_lossy();
            if name_str.ends_with(".prompt.txt") {
                let _ = std::fs::remove_file(file.path());
            }
        }
    }
}

#[cfg(not(debug_assertions))]
fn cleanup_scripts_dir(scripts: &Path) {
    if !scripts.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(scripts) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        // Keep the only runtime script.
        if name_str == "desktop_setup.py" {
            continue;
        }
        let path = entry.path();
        let _ = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
    }
}

/// `backend/scripts/` only needs `download_models` at runtime. Drop voice-gen
/// helpers left behind by older installers.
#[cfg(not(debug_assertions))]
fn cleanup_backend_dev_scripts(scripts: &Path) {
    if !scripts.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(scripts) else {
        return;
    };
    const JUNK: &[&str] = &[
        "fetch_builtin_voices.py",
        "gen_demo_voices.py",
        "gen_demo_voices.ps1",
        "gen_elevenlabs_voices.py",
    ];
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let path = entry.path();
        if JUNK.iter().any(|j| *j == name_str) {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        if name_str == "__pycache__" {
            let _ = std::fs::remove_dir_all(&path);
            continue;
        }
        // Also drop compiled leftovers of those tools if present.
        if name_str.starts_with("fetch_builtin_voices.")
            || name_str.starts_with("gen_demo_voices.")
            || name_str.starts_with("gen_elevenlabs_voices.")
        {
            let _ = if path.is_dir() {
                std::fs::remove_dir_all(&path)
            } else {
                std::fs::remove_file(&path)
            };
        }
    }
}

#[cfg(debug_assertions)]
pub fn cleanup_legacy_install_files(_app: &AppHandle) {}

/// Probe outbound connectivity (DNS + TCP 443). Setup downloads need the network.
pub fn probe_online() -> bool {
    use std::net::{TcpStream, ToSocketAddrs};
    use std::time::Duration;

    const TIMEOUT: Duration = Duration::from_secs(2);
    // Hosts the installer actually needs, plus a DNS-free IP fallback first.
    const TARGETS: &[(&str, u16)] = &[
        ("1.1.1.1", 443),
        ("pypi.org", 443),
        ("huggingface.co", 443),
    ];

    for &(host, port) in TARGETS {
        let Ok(addrs) = (host, port).to_socket_addrs() else {
            continue;
        };
        for addr in addrs.take(1) {
            if TcpStream::connect_timeout(&addr, TIMEOUT).is_ok() {
                return true;
            }
        }
    }
    false
}

#[tauri::command]
pub fn check_online() -> bool {
    probe_online()
}

#[tauri::command]
pub fn get_runtime_status(app: AppHandle) -> Result<serde_json::Value, String> {
    let runtime = runtime_dir(&app)?;
    let ready = is_setup_complete(&runtime);
    let env_ready = is_env_ready(&runtime);
    let resume = setup_resume_mode(&runtime);
    let port = {
        let state = app.state::<BackendState>();
        let value = *state.port.lock().map_err(|e| e.to_string())?;
        value
    };
    Ok(serde_json::json!({
        "runtime": runtime.to_string_lossy(),
        "ready": ready,
        "envReady": env_ready,
        "resumeMode": resume,
        "needsReset": resume == "repair",
        "port": port,
        "backendUrl": format!("http://127.0.0.1:{port}"),
    }))
}

#[tauri::command]
pub fn reset_setup(app: AppHandle) -> Result<(), String> {
    let runtime = runtime_dir(&app)?;
    wipe_partial_setup(&runtime)
}

#[tauri::command]
pub async fn run_setup(app: AppHandle, reset: Option<bool>) -> Result<(), String> {
    let runtime = runtime_dir(&app)?;
    let script = setup_script_path(&app)?;
    let do_reset = reset.unwrap_or(false);
    let host = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let emit = |phase: &str, percent: u32, message: &str| {
            let _ = host.emit(
                "setup://progress",
                SetupEvent {
                    r#type: "progress".into(),
                    phase: Some(phase.into()),
                    percent: Some(percent),
                    message: Some(message.into()),
                },
            );
        };

        emit("uv", 2, "Looking for uv…");
        let uv = ensure_uv(|msg| emit("uv", 4, msg))?;
        emit("uv", 8, "uv ready");

        // App-local Python + cache (same layout desktop_setup.py expects).
        // Important: do NOT launch the setup script via `uv run` — that holds the
        // uv cache lock, and nested `uv pip` inside the script would wait forever.
        let tools_python = runtime.join("tools").join("python");
        let uv_cache = runtime
            .parent()
            .map(|p| p.join(".uv-cache"))
            .unwrap_or_else(|| runtime.join(".uv-cache"));
        let _ = std::fs::create_dir_all(&tools_python);
        let _ = std::fs::create_dir_all(&uv_cache);

        emit("python", 10, "Installing Python 3.12 for Sonora…");
        let py = ensure_bootstrap_python(&uv, &tools_python, &uv_cache)?;
        emit(
            "python",
            14,
            &format!("Python ready: {}", py.display()),
        );

        let mut cmd = Command::new(&py);
        configure_command(&mut cmd);
        cmd.arg("-u")
            .arg(&script)
            .arg("--runtime")
            .arg(&runtime)
            // Models are chosen in the first-run onboarding UI after setup.
            .arg("--skip-model");
        if do_reset {
            cmd.arg("--reset");
        }
        let models = runtime.join("backend").join("models");
        let _ = std::fs::create_dir_all(&models);
        let mut child = cmd
            .env("PYTHONUNBUFFERED", "1")
            .env("UV_CACHE_DIR", &uv_cache)
            .env("UV_PYTHON_INSTALL_DIR", &tools_python)
            .env("UV_LINK_MODE", "copy")
            .env("HF_HOME", &models)
            .env("HUGGINGFACE_HUB_CACHE", models.join("hub"))
            .env("HF_HUB_DISABLE_SYMLINKS", "1")
            .env("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("failed to start setup: {e}"))?;

        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        use std::io::{BufRead, BufReader};
        use std::thread;

        let host_err = host.clone();
        let err_thread = thread::spawn(move || {
            for line in BufReader::new(stderr).lines().flatten() {
                if line.trim().is_empty() {
                    continue;
                }
                let _ = host_err.emit(
                    "setup://progress",
                    SetupEvent {
                        r#type: "log".into(),
                        phase: None,
                        percent: None,
                        message: Some(line),
                    },
                );
            }
        });

        for line in BufReader::new(stdout).lines().flatten() {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
                let event = SetupEvent {
                    r#type: value
                        .get("type")
                        .and_then(|v| v.as_str())
                        .unwrap_or("log")
                        .to_string(),
                    phase: value
                        .get("phase")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    percent: value
                        .get("percent")
                        .and_then(|v| v.as_u64())
                        .map(|n| n as u32),
                    message: value
                        .get("message")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                        .or_else(|| {
                            value
                                .get("cmd")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string())
                        }),
                };
                let _ = host.emit("setup://progress", event);
            } else if !line.trim().is_empty() {
                let _ = host.emit(
                    "setup://progress",
                    SetupEvent {
                        r#type: "log".into(),
                        phase: None,
                        percent: None,
                        message: Some(line),
                    },
                );
            }
        }

        let status = child.wait().map_err(|e| format!("setup wait: {e}"))?;
        let _ = err_thread.join();
        if !status.success() {
            let _ = host.emit(
                "setup://progress",
                SetupEvent {
                    r#type: "error".into(),
                    phase: None,
                    percent: None,
                    message: Some(format!("Setup exited with {status}")),
                },
            );
            return Err(format!("setup failed: {status}"));
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("join: {e}"))?
}

/// Install/find a managed CPython 3.12, then return its executable path.
/// Used to launch desktop_setup.py without nesting another `uv` process.
fn ensure_bootstrap_python(
    uv: &Path,
    tools_python: &Path,
    uv_cache: &Path,
) -> Result<PathBuf, String> {
    let mut install = Command::new(uv);
    configure_command(&mut install);
    let status = install
        .args(["python", "install", "3.12"])
        .env("UV_CACHE_DIR", uv_cache)
        .env("UV_PYTHON_INSTALL_DIR", tools_python)
        .env("UV_LINK_MODE", "copy")
        .status()
        .map_err(|e| format!("uv python install failed to start: {e}"))?;
    if !status.success() {
        return Err(format!("uv python install 3.12 failed: {status}"));
    }

    let mut find = Command::new(uv);
    configure_command(&mut find);
    let output = find
        .args(["python", "find", "3.12"])
        .env("UV_CACHE_DIR", uv_cache)
        .env("UV_PYTHON_INSTALL_DIR", tools_python)
        .output()
        .map_err(|e| format!("uv python find failed: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "uv python find 3.12 failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if path.is_empty() {
        return Err("uv python find 3.12 returned an empty path".into());
    }
    let py = PathBuf::from(path);
    if !py.is_file() {
        return Err(format!("managed Python not found at {}", py.display()));
    }
    Ok(py)
}

/// Find or install `uv` — winget first. Never requires a global Python.
fn ensure_uv<F>(mut on_progress: F) -> Result<PathBuf, String>
where
    F: FnMut(&str),
{
    if let Some(p) = find_uv() {
        return Ok(p);
    }

    on_progress("uv not found — installing with winget…");
    if try_winget_install_uv() {
        if let Some(p) = find_uv() {
            return Ok(p);
        }
        on_progress("winget finished but uv not on PATH yet — trying standalone installer…");
    } else {
        on_progress("winget unavailable or failed — trying standalone installer…");
    }

    if try_standalone_install_uv()? {
        if let Some(p) = find_uv() {
            return Ok(p);
        }
    }

    Err(
        "Could not install uv. On Windows run: winget install -e --id astral-sh.uv \
         then retry setup. No global Python is required."
            .into(),
    )
}

fn find_uv() -> Option<PathBuf> {
    if let Ok(p) = which_program("uv") {
        return Some(p);
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        candidates.push(
            local
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("uv.exe"),
        );
        candidates.push(local.join("Programs").join("uv").join("uv.exe"));
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        let home = PathBuf::from(home);
        candidates.push(home.join(".local").join("bin").join("uv.exe"));
        candidates.push(home.join(".cargo").join("bin").join("uv.exe"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn try_winget_install_uv() -> bool {
    let Ok(winget) = which_program("winget") else {
        return false;
    };
    let mut cmd = Command::new(winget);
    configure_command(&mut cmd);
    cmd.args([
        "install",
        "-e",
        "--id",
        "astral-sh.uv",
        "--accept-package-agreements",
        "--accept-source-agreements",
        "--disable-interactivity",
    ]);
    match cmd.status() {
        Ok(status) => status.success(),
        Err(_) => false,
    }
}

fn try_standalone_install_uv() -> Result<bool, String> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into());
    let dest = PathBuf::from(local).join("Programs").join("uv");
    let _ = std::fs::create_dir_all(&dest);

    let ps = which_program("powershell")
        .or_else(|_| which_program("pwsh"))
        .map_err(|_| "PowerShell not found for uv install".to_string())?;

    let mut cmd = Command::new(ps);
    configure_command(&mut cmd);
    cmd.env("UV_INSTALL_DIR", &dest)
        .env("UV_NO_MODIFY_PATH", "1")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            "irm https://astral.sh/uv/install.ps1 | iex",
        ]);
    let status = cmd
        .status()
        .map_err(|e| format!("uv standalone install failed: {e}"))?;
    Ok(status.success() && dest.join("uv.exe").is_file())
}

fn which_program(name: &str) -> Result<PathBuf, ()> {
    let mut cmd = Command::new(if cfg!(windows) { "where" } else { "which" });
    configure_command(&mut cmd);
    let output = cmd.arg(name).output().map_err(|_| ())?;
    if !output.status.success() {
        return Err(());
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let first = text.lines().next().unwrap_or("").trim();
    if first.is_empty() {
        return Err(());
    }
    Ok(PathBuf::from(first))
}

#[tauri::command]
pub async fn start_backend(app: AppHandle, state: State<'_, BackendState>) -> Result<u16, String> {
    let runtime = runtime_dir(&app)?;
    if !is_setup_complete(&runtime) {
        return Err("Setup is not complete yet".into());
    }
    {
        let guard = state.child.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            let port = *state.port.lock().map_err(|e| e.to_string())?;
            return Ok(port);
        }
    }

    let port: u16 = 8880;
    // Previous session may have left a listener on this port.
    kill_listeners_on_port(port);

    let py = venv_python(&runtime);
    let mut cmd = Command::new(&py);
    configure_command(&mut cmd);
    // Use -c + import instead of -m: Nuitka-compiled extension modules cannot
    // be executed via runpy / python -m after sources are stripped from the
    // release bundle. Plain .py still imports fine in development.
    cmd.current_dir(&runtime)
        .arg("-c")
        .arg("from backend.cli import main; main()")
        .arg("--engine")
        .arg("kokoro")
        .arg("--device")
        .arg("auto")
        .arg("--port")
        .arg(port.to_string());

    // Persist backend stdio — null sinks hid every ASR crash from the user.
    let log_dir = runtime.join("backend").join("logs");
    let _ = std::fs::create_dir_all(&log_dir);
    let stdio_path = log_dir.join("backend-stdio.log");
    match std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&stdio_path)
    {
        Ok(file) => {
            match file.try_clone() {
                Ok(clone) => {
                    cmd.stdout(Stdio::from(file)).stderr(Stdio::from(clone));
                }
                Err(_) => {
                    cmd.stdout(Stdio::from(file)).stderr(Stdio::null());
                }
            }
        }
        Err(_) => {
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }

    let models = runtime.join("backend").join("models");
    let _ = std::fs::create_dir_all(&models);
    cmd.env("HF_HOME", &models);
    cmd.env("HUGGINGFACE_HUB_CACHE", models.join("hub"));
    // Windows: avoid WinError 1314 when creating HF cache symlinks.
    cmd.env("HF_HUB_DISABLE_SYMLINKS", "1");
    cmd.env("HF_HUB_DISABLE_SYMLINKS_WARNING", "1");

    let child = cmd
        .spawn()
        .map_err(|e| format!("failed to start backend ({}): {e}", py.display()))?;

    #[cfg(windows)]
    {
        if let Some(job) = attach_kill_on_close_job(&child) {
            *state.job.lock().map_err(|e| e.to_string())? = Some(job);
        }
    }

    let mut child = child;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
    loop {
        if std::time::Instant::now() > deadline {
            let pid = child.id();
            kill_process_tree(pid);
            let _ = child.wait();
            #[cfg(windows)]
            {
                if let Ok(mut job) = state.job.lock() {
                    job.take();
                }
            }
            return Err("Backend did not become ready in time".into());
        }
        if let Ok(mut stream) = std::net::TcpStream::connect_timeout(
            &([127, 0, 0, 1], port).into(),
            std::time::Duration::from_millis(200),
        ) {
            use std::io::{Read, Write};
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(800)));
            let req = format!(
                "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
            );
            if stream.write_all(req.as_bytes()).is_ok() {
                let mut buf = [0u8; 256];
                if let Ok(n) = stream.read(&mut buf) {
                    let text = String::from_utf8_lossy(&buf[..n]);
                    if text.contains("200") || text.contains("\"status\"") {
                        break;
                    }
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(400));
    }

    *state.port.lock().map_err(|e| e.to_string())? = port;
    *state.child.lock().map_err(|e| e.to_string())? = Some(child);
    Ok(port)
}

#[tauri::command]
pub fn stop_backend(state: State<'_, BackendState>) -> Result<(), String> {
    force_stop(&state);
    Ok(())
}

#[tauri::command]
pub async fn download_model(app: AppHandle, engine: String) -> Result<(), String> {
    let runtime = runtime_dir(&app)?;
    if !is_setup_complete(&runtime) {
        return Err("Finish setup before downloading more models".into());
    }
    let allowed = [
        "vibevoice",
        "kokoro",
        "whisper",
        "omnivoice",
        "voxcpm",
        "qwen",
        "chatterbox",
    ];
    if !allowed.contains(&engine.as_str()) {
        return Err(format!("unknown engine '{engine}'"));
    }
    let py = venv_python(&runtime);
    let host = app.clone();
    let engine_name = engine.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new(&py);
        configure_command(&mut cmd);
        let models = runtime.join("backend").join("models");
        let _ = std::fs::create_dir_all(&models);
        let mut child = cmd
            .current_dir(&runtime)
            .arg("-c")
            .arg("from backend.scripts.download_models import main; main()")
            .arg("--models")
            .arg(&engine_name)
            .env("HF_HOME", &models)
            .env("HUGGINGFACE_HUB_CACHE", models.join("hub"))
            .env("HF_HUB_DISABLE_SYMLINKS", "1")
            .env("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("download spawn failed: {e}"))?;
        if let Some(stdout) = child.stdout.take() {
            use std::io::{BufRead, BufReader};
            for line in BufReader::new(stdout).lines().flatten() {
                let _ = host.emit(
                    "setup://progress",
                    SetupEvent {
                        r#type: "log".into(),
                        phase: Some("download".into()),
                        percent: None,
                        message: Some(line),
                    },
                );
            }
        }
        let status = child.wait().map_err(|e| format!("download wait: {e}"))?;
        if !status.success() {
            return Err(format!("download failed: {status}"));
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("join: {e}"))?
}

#[tauri::command]
pub fn open_models_folder(app: AppHandle) -> Result<(), String> {
    let runtime = runtime_dir(&app)?;
    let models = runtime.join("backend").join("models");
    let _ = std::fs::create_dir_all(&models);
    open_path_in_file_manager(&models)
}

#[tauri::command]
pub fn open_downloads_folder() -> Result<(), String> {
    let downloads = downloads_dir()?;
    let _ = std::fs::create_dir_all(&downloads);
    open_path_in_file_manager(&downloads)
}

/// Write bytes into the user Downloads folder (Tauri WebView downloads are flaky).
#[tauri::command]
pub fn save_download_file(filename: String, contents: Vec<u8>) -> Result<String, String> {
    let downloads = downloads_dir()?;
    std::fs::create_dir_all(&downloads).map_err(|e| format!("create Downloads: {e}"))?;
    let safe = Path::new(&filename)
        .file_name()
        .ok_or_else(|| "invalid filename".to_string())?;
    let path = downloads.join(safe);
    std::fs::write(&path, &contents).map_err(|e| format!("write file: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

fn downloads_dir() -> Result<PathBuf, String> {
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        return Ok(PathBuf::from(home).join("Downloads"));
    }
    Err("could not resolve Downloads folder".into())
}

fn open_path_in_file_manager(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("explorer");
        configure_command(&mut cmd);
        cmd.arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

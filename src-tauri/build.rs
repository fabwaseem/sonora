use std::path::Path;
use std::process::Command;

fn main() {
    // tauri.conf.json bundles ../runtime-protected — create a skip-compile
    // copy when missing so `cargo check` / `tauri dev` can resolve resources.
    // Release builds regenerate it via beforeBuildCommand (Nuitka protect).
    ensure_runtime_protected();
    tauri_build::build()
}

fn ensure_runtime_protected() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let protected = manifest.join("..").join("runtime-protected");
    if protected.is_dir() {
        return;
    }
    let script = manifest.join("..").join("scripts").join("protect_backend.py");
    if !script.is_file() {
        println!("cargo:warning=protect_backend.py missing; runtime-protected not created");
        return;
    }
    let status = Command::new("python")
        .arg(&script)
        .arg("--skip-compile")
        .current_dir(manifest.join(".."))
        .status();
    match status {
        Ok(s) if s.success() => {}
        Ok(s) => println!(
            "cargo:warning=protect_backend.py --skip-compile failed (exit {s}); \
             create runtime-protected manually before release builds"
        ),
        Err(e) => println!("cargo:warning=could not run protect_backend.py: {e}"),
    }
}

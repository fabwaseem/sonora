#!/usr/bin/env python3
"""First-run installer for Sonora.

No global Python install. Flow:

1. Ensure ``uv`` is on the machine (winget ``astral-sh.uv``, else official installer)
2. ``uv python install 3.12`` into the app tools dir
3. Create the app venv with that managed interpreter
4. Install torch + deps (voice / STT models download in onboarding)

The Tauri shell installs ``uv`` (winget), installs managed CPython 3.12, then
runs this script with that interpreter directly — never via nested ``uv run``
(that deadlocks on the shared uv cache lock).

Emits one NDJSON object per line on stdout for the Tauri UI.

Usage:
  uv python install 3.12
  "$(uv python find 3.12)" scripts/desktop_setup.py --runtime <dir> [...]
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

# Pin so every machine gets the same interpreter (matches VoxCPM 3.10-3.12).
PINNED_PYTHON = "3.12"

# Human-friendly labels for heartbeat / progress (UI may also map these).
PHASE_LABELS = {
    "start": "getting started",
    "uv": "installing tools",
    "python": "installing Python",
    "venv": "creating workspace",
    "torch": "installing the AI engine",
    "deps": "installing packages",
    "kokoro": "preparing the voice engine",
    "model": "downloading the voice model",
    "ui": "finishing up",
    "done": "done",
}


def _configure_stdio() -> None:
    """Windows consoles default to cp1252 - force UTF-8 so progress JSON never crashes."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:
            pass


def emit(**payload: object) -> None:
    # ensure_ascii=True so even a cp1252 pipe can't blow up on arrows/emoji.
    line = json.dumps(payload, ensure_ascii=True)
    try:
        print(line, flush=True)
    except UnicodeEncodeError:
        sys.stdout.buffer.write((line + "\n").encode("utf-8", errors="replace"))
        sys.stdout.buffer.flush()


def normal_path(path: Path) -> Path:
    """Drop Windows ``\\\\?\\`` extended prefixes (break ``venv`` / many tools)."""
    raw = str(path)
    if raw.startswith("\\\\?\\UNC\\"):
        raw = "\\" + raw[7:]
    elif raw.startswith("\\\\?\\"):
        raw = raw[4:]
    return Path(raw)


def run(
    cmd: list[str],
    *,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    capture: bool = False,
) -> subprocess.CompletedProcess[str]:
    emit(type="cmd", cmd=" ".join(cmd))
    return subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        env=env,
        text=True,
        capture_output=capture,
    )


def run_streaming(
    cmd: list[str],
    *,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    phase: str = "deps",
    percent_start: int = 20,
    percent_end: int = 45,
    heartbeat_s: float = 8.0,
) -> tuple[int, list[str]]:
    """Run a long command, forwarding uv/pip progress (including ``\\r`` updates).

    Returns ``(exit_code, recent_log_lines)`` so callers can surface the real
    failure reason (Windows often only shows the first line of a uv error).
    """
    import re
    import threading
    import time

    emit(type="cmd", cmd=" ".join(cmd))
    merged_env = dict(env or os.environ)
    merged_env.setdefault("PYTHONUNBUFFERED", "1")

    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(cwd) if cwd else None,
            env=merged_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            bufsize=0,
        )
    except OSError as exc:
        emit(type="error", message=str(exc))
        return 1, [str(exc)]

    assert proc.stdout is not None
    last_emit = 0.0
    started = time.monotonic()
    buf = b""
    pct_re = re.compile(r"(\d{1,3})%")
    stop_hb = threading.Event()
    recent: list[str] = []

    def note(text: str) -> None:
        recent.append(text)
        if len(recent) > 40:
            del recent[:-40]

    def heartbeat() -> None:
        while not stop_hb.wait(heartbeat_s):
            elapsed = int(time.monotonic() - started)
            mins, secs = divmod(elapsed, 60)
            label = PHASE_LABELS.get(phase, phase)
            emit(
                type="progress",
                phase=phase,
                percent=percent_start,
                message=(
                    f"Still {label}… {mins}m {secs:02d}s elapsed "
                    "(large downloads can take a while)"
                ),
            )

    hb = threading.Thread(target=heartbeat, daemon=True)
    hb.start()

    try:
        while True:
            chunk = proc.stdout.read(256)
            if not chunk:
                break
            buf += chunk
            while True:
                idx_n = buf.find(b"\n")
                idx_r = buf.find(b"\r")
                candidates = [i for i in (idx_n, idx_r) if i >= 0]
                if not candidates:
                    break
                idx = min(candidates)
                raw = buf[:idx]
                buf = buf[idx + 1 :]
                if idx_r == idx and buf.startswith(b"\n"):
                    buf = buf[1:]
                text = raw.decode("utf-8", errors="replace").strip()
                if not text:
                    continue
                text = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", text).strip()
                if not text:
                    continue
                now = time.monotonic()
                important = (
                    text.lower().startswith("downloaded")
                    or "error" in text.lower()
                    or "failed" in text.lower()
                    or "warning" in text.lower()
                )
                if not important and (now - last_emit) < 0.6:
                    continue
                last_emit = now
                note(text[:400])
                m = pct_re.search(text)
                if m:
                    frac = min(100, max(0, int(m.group(1)))) / 100.0
                    pct = int(percent_start + (percent_end - percent_start) * frac)
                    emit(type="progress", phase=phase, percent=pct, message=text[:400])
                else:
                    emit(type="log", message=text[:400])
                    emit(
                        type="progress",
                        phase=phase,
                        percent=percent_start,
                        message=text[:400],
                    )
        if buf.strip():
            text = buf.decode("utf-8", errors="replace").strip()
            text = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", text).strip()
            if text:
                note(text[:400])
                emit(type="log", message=text[:400])
    finally:
        stop_hb.set()
        hb.join(timeout=1.0)

    return int(proc.wait()), recent


def torch_already_usable(py: Path, want_cuda_tag: str | None) -> bool:
    """Skip a multi-GB reinstall when the venv already has a matching torch."""
    code = (
        "import torch; "
        "print(torch.__version__); "
        "print(getattr(torch.version, 'cuda', None) or ''); "
        "print(torch.cuda.is_available())"
    )
    try:
        out = subprocess.run(
            [str(py), "-c", code],
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    if out.returncode != 0:
        return False
    lines = [ln.strip() for ln in out.stdout.splitlines() if ln.strip()]
    if not lines:
        return False
    version = lines[0]
    if want_cuda_tag:
        # e.g. want cu128 -> version should contain +cu128
        if f"+{want_cuda_tag}" not in version and want_cuda_tag not in version:
            return False
    emit(type="info", message=f"Existing torch looks good: {version}")
    return True


def which(name: str) -> str | None:
    return shutil.which(name) or shutil.which(f"{name}.exe") or shutil.which(f"{name}.cmd")


def find_git() -> Path | None:
    found = which("git")
    if found:
        return Path(found)
    # winget installs often aren't on PATH until a new shell
    for candidate in (
        Path(r"C:\Program Files\Git\cmd\git.exe"),
        Path(r"C:\Program Files\Git\bin\git.exe"),
        Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Git" / "cmd" / "git.exe",
    ):
        if candidate.is_file():
            return candidate
    return None


def ensure_git() -> None:
    """VibeVoice installs from git+https — need a real git binary on Windows."""
    if find_git() is not None:
        emit(type="progress", phase="uv", percent=9, message="Git ready")
        return

    emit(
        type="progress",
        phase="uv",
        percent=7,
        message="Installing Git (needed to download the voice engine package)…",
    )
    winget = which("winget")
    if not winget:
        emit(
            type="error",
            message=(
                "Git is not installed and winget was not found. "
                "Install Git from https://git-scm.com/download/win and retry setup."
            ),
        )
        sys.exit(1)

    cmd = [
        winget,
        "install",
        "-e",
        "--id",
        "Git.Git",
        "--accept-package-agreements",
        "--accept-source-agreements",
        "--disable-interactivity",
    ]
    if run(cmd).returncode != 0 or find_git() is None:
        emit(
            type="error",
            message=(
                "Could not install Git. Install it from https://git-scm.com/download/win "
                "then retry setup."
            ),
        )
        sys.exit(1)
    emit(type="progress", phase="uv", percent=9, message=f"Git ready: {find_git()}")


def _path_with_git(env: dict[str, str]) -> dict[str, str]:
    """Ensure git's directory is on PATH for uv's git+https installs."""
    git = find_git()
    if git is None:
        return env
    git_dir = str(git.parent)
    path = env.get("PATH", "")
    if git_dir.lower() not in path.lower():
        env = {**env, "PATH": git_dir + os.pathsep + path}
    return env


def venv_dir(runtime: Path) -> Path:
    return runtime / "backend" / "venv"


def venv_python(runtime: Path) -> Path:
    if os.name == "nt":
        return venv_dir(runtime) / "Scripts" / "python.exe"
    return venv_dir(runtime) / "bin" / "python"


def tools_dir(runtime: Path) -> Path:
    return runtime / "tools" / "bin"


# ---------------------------------------------------------------------------
# uv (winget first) + managed CPython 3.12 + venv — no global Python
# ---------------------------------------------------------------------------


def _uv_probe_paths() -> list[Path]:
    """Common places winget / the official installer drop ``uv.exe``."""
    local = os.environ.get("LOCALAPPDATA", "")
    home = Path.home()
    name = "uv.exe" if os.name == "nt" else "uv"
    return [
        Path(local) / "Microsoft" / "WinGet" / "Links" / name,
        Path(local) / "Programs" / "uv" / name,
        home / ".local" / "bin" / name,
        home / ".cargo" / "bin" / name,
    ]


def find_uv(runtime: Path | None = None) -> Path | None:
    if runtime is not None:
        local = tools_dir(runtime) / ("uv.exe" if os.name == "nt" else "uv")
        if local.is_file():
            return local
    found = which("uv")
    if found:
        return Path(found)
    for candidate in _uv_probe_paths():
        if candidate.is_file():
            return candidate
    return None


def _install_uv_winget() -> bool:
    winget = which("winget")
    if not winget:
        return False
    emit(
        type="progress",
        phase="uv",
        percent=4,
        message="Installing uv with winget (no global Python needed)…",
    )
    cmd = [
        winget,
        "install",
        "-e",
        "--id",
        "astral-sh.uv",
        "--accept-package-agreements",
        "--accept-source-agreements",
        "--disable-interactivity",
    ]
    return run(cmd).returncode == 0


def _install_uv_standalone(dest: Path) -> Path | None:
    dest.mkdir(parents=True, exist_ok=True)
    emit(
        type="progress",
        phase="uv",
        percent=5,
        message="Installing uv into app tools…",
    )
    if os.name == "nt":
        ps = which("powershell") or which("pwsh")
        if not ps:
            return None
        env = os.environ.copy()
        env["UV_INSTALL_DIR"] = str(dest)
        env["UV_NO_MODIFY_PATH"] = "1"
        proc = run(
            [
                ps,
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "irm https://astral.sh/uv/install.ps1 | iex",
            ],
            env=env,
        )
        pinned = dest / "uv.exe"
        if proc.returncode == 0 and pinned.is_file():
            return pinned
        return None

    # Non-Windows: curl the official installer into dest.
    sh = which("curl") or which("wget")
    if not sh:
        return None
    # Prefer astral install script when curl is available.
    bash = which("bash") or which("sh")
    if not bash:
        return None
    env = os.environ.copy()
    env["UV_INSTALL_DIR"] = str(dest)
    env["UV_NO_MODIFY_PATH"] = "1"
    proc = run(
        [bash, "-c", "curl -LsSf https://astral.sh/uv/install.sh | sh"],
        env=env,
    )
    pinned = dest / "uv"
    if proc.returncode == 0 and pinned.is_file():
        return pinned
    return None


def ensure_uv(runtime: Path) -> Path:
    """Install uv if needed — winget first, never a global Python."""
    existing = find_uv(runtime)
    if existing is not None:
        emit(type="progress", phase="uv", percent=8, message=f"uv ready: {existing}")
        return existing

    emit(type="progress", phase="uv", percent=3, message="uv not found — installing…")

    if os.name == "nt" and _install_uv_winget():
        again = find_uv(runtime)
        if again is not None:
            emit(type="progress", phase="uv", percent=8, message=f"uv installed via winget: {again}")
            return again
        emit(type="info", message="winget reported success but uv is not on PATH yet — trying standalone…")

    pinned = _install_uv_standalone(tools_dir(runtime))
    if pinned is not None:
        emit(type="progress", phase="uv", percent=8, message=f"uv installed: {pinned}")
        return pinned

    again = find_uv(runtime)
    if again is not None:
        emit(type="progress", phase="uv", percent=8, message=f"uv ready: {again}")
        return again

    emit(
        type="error",
        message=(
            "Could not install uv. On Windows, install it with "
            "`winget install -e --id astral-sh.uv`, then retry setup."
        ),
    )
    sys.exit(1)


def uv_cmd(uv: Path, *args: str) -> list[str]:
    return [str(uv), *args]


def uv_env(runtime: Path) -> dict[str, str]:
    env = os.environ.copy()
    # Keep cache outside backend/ so Tauri resource globs never walk it.
    cache = runtime.parent / ".uv-cache"
    cache.mkdir(parents=True, exist_ok=True)
    env["UV_CACHE_DIR"] = str(cache)
    env["UV_PYTHON_INSTALL_DIR"] = str(runtime / "tools" / "python")
    # Windows + multi-volume (or AV locks) make hardlinks flaky ("Failed to
    # install: propcache-....whl"). Copy mode is slower but reliable.
    env["UV_LINK_MODE"] = "copy"
    return _path_with_git(env)


def ensure_managed_python(uv: Path, runtime: Path) -> None:
    emit(
        type="progress",
        phase="python",
        percent=10,
        message=f"Installing Python {PINNED_PYTHON} with uv (app-local, not global)…",
    )
    env = uv_env(runtime)
    proc = run(
        uv_cmd(uv, "python", "install", PINNED_PYTHON),
        env=env,
    )
    if proc.returncode != 0:
        emit(type="error", message=f"uv python install {PINNED_PYTHON} failed")
        sys.exit(1)
    emit(
        type="progress",
        phase="python",
        percent=14,
        message=f"Python {PINNED_PYTHON} ready",
    )


def ensure_venv(uv: Path, runtime: Path) -> Path:
    py = venv_python(runtime)
    vd = venv_dir(runtime)
    if py.is_file():
        emit(type="progress", phase="venv", percent=18, message="App virtual environment ready")
        return py

    # Wipe a broken half-created venv from a previous failed run.
    if vd.exists() and not py.is_file():
        emit(type="info", message="Removing incomplete venv from a previous attempt...")
        shutil.rmtree(vd, ignore_errors=True)

    emit(
        type="progress",
        phase="venv",
        percent=15,
        message=f"Creating app workspace with Python {PINNED_PYTHON}…",
    )
    env = uv_env(runtime)
    proc = run(
        uv_cmd(uv, "venv", "--python", PINNED_PYTHON, str(vd)),
        env=env,
    )
    if proc.returncode != 0 or not py.is_file():
        emit(type="error", message="Failed to create app virtual environment with uv")
        sys.exit(1)
    emit(type="progress", phase="venv", percent=18, message="App virtual environment created")
    return py


# ---------------------------------------------------------------------------
# Dependencies
# ---------------------------------------------------------------------------


def detect_cuda_index(runtime: Path) -> str | None:
    root = str(runtime)
    if root not in sys.path:
        sys.path.insert(0, root)
    try:
        from tools import envdetect  # type: ignore
    except Exception as exc:  # noqa: BLE001
        emit(type="info", message=f"GPU detect unavailable ({exc}) - CPU torch")
        return None
    tag = envdetect.detect_cuda_tag()
    emit(type="info", message=f"GPU detection -> {tag or 'cpu'}")
    return envdetect.torch_index_url(tag) if tag else None


def install_torch(uv: Path, runtime: Path, py: Path) -> None:
    emit(
        type="progress",
        phase="torch",
        percent=20,
        message="Installing the AI engine (this can take a few minutes)…",
    )
    index = detect_cuda_index(runtime)
    tag = None
    if index and "/cu" in index:
        tag = index.rstrip("/").rsplit("/", 1)[-1]  # cu128
    if torch_already_usable(py, tag):
        emit(type="progress", phase="torch", percent=48, message="PyTorch already installed - skipping")
        return

    env = uv_env(runtime)
    extra = ["--python", str(py), "torch", "torchaudio"]
    if index:
        extra += ["--index-url", index]
        emit(type="info", message=f"Using torch index {index}")
    code, recent = run_streaming(
        uv_cmd(uv, "pip", "install", *extra),
        env=env,
        phase="torch",
        percent_start=22,
        percent_end=48,
        heartbeat_s=10.0,
    )
    if code != 0:
        for line in recent[-8:]:
            emit(type="log", message=line)
        emit(type="error", message="Failed to install PyTorch")
        sys.exit(1)
    emit(type="progress", phase="torch", percent=48, message="PyTorch installed")


def install_backend_deps(uv: Path, runtime: Path, py: Path) -> None:
    emit(type="progress", phase="deps", percent=52, message="Installing packages…")
    req = runtime / "backend" / "requirements.txt"
    env = uv_env(runtime)
    base_cmd = uv_cmd(
        uv,
        "pip",
        "install",
        "--python",
        str(py),
        "--link-mode",
        "copy",
        "-r",
        str(req),
    )

    code, recent = run_streaming(
        base_cmd,
        env=env,
        cwd=runtime,
        phase="deps",
        percent_start=52,
        percent_end=68,
        heartbeat_s=12.0,
    )
    if code != 0:
        log_blob = "\n".join(recent[-20:]).lower()
        git_fail = "git operation failed" in log_blob or (
            "vibevoice @" in log_blob and "git" in log_blob
        )
        for line in recent[-12:]:
            emit(type="log", message=line)

        if git_fail:
            emit(
                type="error",
                message=(
                    "Could not download the VibeVoice package from GitHub. "
                    "Check your internet connection, then retry. "
                    "If Git was just installed, close Sonora fully and try again."
                ),
            )
            sys.exit(1)

        emit(
            type="info",
            message="Backend deps hit a Windows install flake - cleaning cache and retrying...",
        )
        # Corrupted/partial wheels from interrupted downloads cause
        # "Metadata field Name not found" / random Failed to install: *.whl
        cache_dir = runtime.parent / ".uv-cache"
        emit(type="info", message=f"Cleaning uv cache at {cache_dir}...")
        # --force: don't hang if a stale lock remains from a crashed uv process
        run(uv_cmd(uv, "cache", "clean", "--force"), env=env)
        code, recent = run_streaming(
            base_cmd,
            env=env,
            cwd=runtime,
            phase="deps",
            percent_start=60,
            percent_end=70,
            heartbeat_s=12.0,
        )
    if code != 0:
        for line in recent[-15:]:
            emit(type="log", message=line)
        detail = next(
            (ln for ln in reversed(recent) if "fail" in ln.lower() or "error" in ln.lower()),
            "unknown error",
        )
        emit(type="error", message=f"Failed to install backend requirements: {detail}")
        sys.exit(1)
    emit(type="progress", phase="deps", percent=70, message="Backend dependencies installed")
    repair_corrupted_packages(uv, runtime, py)
    install_kokoro_runtime_deps(uv, runtime, py)


def _site_packages(py: Path) -> Path:
    if sys.platform == "win32":
        return py.parent.parent / "Lib" / "site-packages"
    # unix: venv/lib/pythonX.Y/site-packages
    lib = py.parent.parent / "lib"
    if lib.is_dir():
        for child in lib.iterdir():
            if child.name.startswith("python"):
                sp = child / "site-packages"
                if sp.is_dir():
                    return sp
    return lib / "site-packages"


def repair_corrupted_packages(uv: Path, runtime: Path, py: Path) -> None:
    """Reinstall packages whose .py files were zeroed (Windows copy/AV flake)."""
    emit(type="progress", phase="deps", percent=71, message="Checking package integrity...")
    site = _site_packages(py)
    if not site.is_dir():
        return
    bad: dict[str, int] = {}
    for path in site.rglob("*.py"):
        try:
            data = path.read_bytes()
        except OSError:
            continue
        if not data:
            continue
        if data.count(0) > max(32, len(data) // 4):
            pkg = path.relative_to(site).parts[0]
            # dist-info / egg dirs aren't packages
            if pkg.endswith((".dist-info", ".egg-info")):
                continue
            bad[pkg] = bad.get(pkg, 0) + 1
    if not bad:
        emit(type="progress", phase="deps", percent=72, message="Package integrity OK")
        return
    # Map import folder → pip name when they differ
    rename = {"en_core_web_sm": "en-core-web-sm", "PIL": "Pillow", "yaml": "PyYAML"}
    env = uv_env(runtime)
    for pkg, count in sorted(bad.items()):
        pip_name = rename.get(pkg, pkg)
        emit(
            type="info",
            message=f"Repairing corrupted package {pip_name} ({count} null-byte files)...",
        )
        # Wipe the broken tree so we never import stubs mid-reinstall.
        target = site / pkg
        if target.is_dir():
            shutil.rmtree(target, ignore_errors=True)
        for leftover in site.glob(f"{pkg}-*.dist-info"):
            shutil.rmtree(leftover, ignore_errors=True)
        code, recent = run_streaming(
            uv_cmd(
                uv,
                "pip",
                "install",
                "--python",
                str(py),
                "--link-mode",
                "copy",
                "--reinstall-package",
                pip_name,
                "--no-cache",
                pip_name,
            ),
            env=env,
            cwd=runtime,
            phase="deps",
            percent_start=72,
            percent_end=74,
            heartbeat_s=10.0,
        )
        if code != 0:
            for line in recent[-8:]:
                emit(type="log", message=line)
            emit(type="error", message=f"Failed to repair package {pip_name}")
            sys.exit(1)
    emit(type="progress", phase="deps", percent=74, message="Corrupted packages repaired")


# spaCy English model required by misaki (Kokoro G2P). Do NOT use
# `spacy.cli.download` — on Windows it shells out to `uv` and SystemExit(2)
# when no project venv is detected ("No virtual environment found").
SPACY_EN_WHEEL = (
    "https://github.com/explosion/spacy-models/releases/download/"
    "en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl"
)


def install_kokoro_runtime_deps(uv: Path, runtime: Path, py: Path) -> None:
    """Ensure Kokoro can actually run (spaCy EN model + import check)."""
    emit(
        type="progress",
        phase="kokoro",
        percent=76,
        message="Installing Kokoro spaCy English model (~12 MB)...",
    )
    env = uv_env(runtime)
    # Skip if already importable.
    probe = subprocess.run(
        [str(py), "-c", "import spacy; spacy.load('en_core_web_sm')"],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if probe.returncode != 0:
        code, recent = run_streaming(
            uv_cmd(
                uv,
                "pip",
                "install",
                "--python",
                str(py),
                "--link-mode",
                "copy",
                "--no-cache",
                SPACY_EN_WHEEL,
            ),
            env=env,
            cwd=runtime,
            phase="kokoro",
            percent_start=76,
            percent_end=80,
            heartbeat_s=10.0,
        )
        if code != 0:
            for line in recent[-10:]:
                emit(type="log", message=line)
            emit(type="error", message="Failed to install spaCy en_core_web_sm for Kokoro")
            sys.exit(1)
    else:
        emit(type="progress", phase="kokoro", percent=79, message="spaCy English model already present")

    emit(type="progress", phase="kokoro", percent=81, message="Verifying Kokoro import...")
    check = subprocess.run(
        [
            str(py),
            "-c",
            "from kokoro import KPipeline; import spacy; spacy.load('en_core_web_sm'); print('ok')",
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    if check.returncode != 0:
        detail = (check.stderr or check.stdout or "unknown").strip()[-400:]
        emit(type="error", message=f"Kokoro import check failed: {detail}")
        sys.exit(1)
    emit(type="progress", phase="kokoro", percent=82, message="Kokoro runtime ready")


def _run_model_download(py: Path, runtime: Path, models: Path) -> tuple[int, str]:
    """Run Kokoro download; return (exit_code, recent_log_blob)."""
    env = os.environ.copy()
    env["PYTHONPATH"] = str(runtime) + os.pathsep + env.get("PYTHONPATH", "")
    # Env alone is not enough on huggingface_hub 0.36 — see hf_paths.py.
    # Still set it for newer hub versions and any child processes.
    env["HF_HUB_DISABLE_SYMLINKS"] = "1"
    env["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
    env["HF_HOME"] = str(models)
    env["HUGGINGFACE_HUB_CACHE"] = str(models / "hub")
    cmd = [str(py), "-m", "backend.scripts.download_models", "--models", "kokoro"]
    emit(type="cmd", cmd=" ".join(cmd))
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(runtime),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
    except OSError as exc:
        emit(type="error", message=str(exc))
        return 1, str(exc)
    assert proc.stdout is not None
    recent: list[str] = []
    for line in proc.stdout:
        line = line.rstrip()
        if line:
            recent.append(line)
            if len(recent) > 40:
                del recent[:-40]
            emit(type="log", message=line[:400])
    return proc.wait(), "\n".join(recent)


def download_default_model(py: Path, runtime: Path, skip: bool) -> None:
    if skip:
        emit(
            type="progress",
            phase="model",
            percent=95,
            message="Voice models will be chosen next — skipping download",
        )
        return
    emit(
        type="progress",
        phase="model",
        percent=82,
        message="Downloading the voice model (~350 MB)…",
    )
    models = runtime / "backend" / "models"
    models.mkdir(parents=True, exist_ok=True)
    kokoro_hub = models / "hub" / "models--hexgrad--Kokoro-82M"

    code, blob = _run_model_download(py, runtime, models)
    if code != 0 and ("WinError 1314" in blob or "symlink" in blob.lower()):
        # Leftover half-linked cache from older builds — clear and retry once.
        if kokoro_hub.exists():
            shutil.rmtree(kokoro_hub, ignore_errors=True)
        emit(
            type="progress",
            phase="model",
            percent=82,
            message="Retrying model download (Windows copy mode)…",
        )
        code, blob = _run_model_download(py, runtime, models)

    if code != 0:
        if "WinError 1314" in blob or "symlink" in blob.lower():
            if kokoro_hub.exists():
                shutil.rmtree(kokoro_hub, ignore_errors=True)
            emit(
                type="error",
                message=(
                    "Model download failed on Windows file links. "
                    "Tap Try again — Sonora will clear the partial cache and retry."
                ),
            )
        else:
            emit(
                type="error",
                message="Voice model download failed. Check your connection and try again.",
            )
        sys.exit(1)
    emit(type="progress", phase="model", percent=95, message="Kokoro model ready")


def check_internet() -> bool:
    """Quick connectivity probe before downloads. Returns True if online."""
    import socket

    targets = [("1.1.1.1", 443), ("pypi.org", 443), ("huggingface.co", 443)]
    for host, port in targets:
        try:
            with socket.create_connection((host, port), timeout=2.0):
                return True
        except OSError:
            continue
    return False


def reset_partial_install(runtime: Path) -> None:
    """Wipe incomplete install artifacts so setup can start clean.

    Keeps downloaded models / HF cache and uv cache to avoid re-downloading GBs.
    """
    backend = runtime / "backend"
    emit(type="progress", phase="start", percent=1, message="Clearing incomplete setup…")
    for name in (".desktop-ready", ".desktop-env-ready"):
        marker = backend / name
        if marker.is_file():
            try:
                marker.unlink()
                emit(type="info", message=f"Removed {name}")
            except OSError as exc:
                emit(type="info", message=f"Could not remove {name}: {exc}")

    vd = venv_dir(runtime)
    if vd.exists():
        emit(type="info", message="Removing incomplete app environment…")
        shutil.rmtree(vd, ignore_errors=True)
        if vd.exists():
            emit(type="error", message=f"Could not fully remove {vd} — close other apps using it and retry")
            sys.exit(1)
    emit(type="progress", phase="start", percent=2, message="Ready to set up from scratch")


def write_marker(
    runtime: Path,
    py: Path,
    *,
    full: bool,
    set_default_engine: bool = True,
) -> None:
    ver = "unknown"
    try:
        out = subprocess.run(
            [str(py), "-c", "import sys; print(sys.version.split()[0])"],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if out.returncode == 0:
            ver = out.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    payload = {
        "engine": "kokoro",
        "platform": platform.platform(),
        "python": ver,
        "pinned_python": PINNED_PYTHON,
        "managed_by": "uv",
        "full": full,
        "models_deferred": not set_default_engine,
    }
    # Phase-1 marker: env/deps only. Full marker unlocks backend launch.
    env_marker = runtime / "backend" / ".desktop-env-ready"
    env_marker.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    if full:
        (runtime / "backend" / ".desktop-ready").write_text(
            json.dumps(payload, indent=2), encoding="utf-8"
        )
        # Prefer letting first-run onboarding pick the engine. Only pin
        # Kokoro when setup actually downloaded it (legacy / --force-model).
        if set_default_engine:
            (runtime / "backend" / ".last_engine").write_text("kokoro\n", encoding="utf-8")


def main() -> int:
    _configure_stdio()
    p = argparse.ArgumentParser()
    p.add_argument("--runtime", type=Path, required=True)
    p.add_argument(
        "--skip-model",
        action="store_true",
        help="Skip default TTS model download (default behavior)",
    )
    p.add_argument(
        "--force-model",
        action="store_true",
        help="Download Kokoro during setup (legacy; onboarding normally does this)",
    )
    p.add_argument(
        "--deps-only",
        action="store_true",
        help="Stop after venv + torch + backend deps (skip model download)",
    )
    p.add_argument(
        "--reset",
        action="store_true",
        help="Delete venv + ready markers, then run a fresh setup (keeps models)",
    )
    args = p.parse_args()

    runtime = normal_path(args.runtime.expanduser().absolute())
    if not (runtime / "backend").is_dir():
        emit(type="error", message=f"runtime backend missing at {runtime}")
        return 1

    if args.reset:
        reset_partial_install(runtime)

    emit(type="progress", phase="start", percent=1, message="Checking internet connection…")
    if not check_internet():
        emit(
            type="error",
            message="No internet connection. Connect to Wi‑Fi or Ethernet, then try again.",
        )
        return 1

    emit(type="progress", phase="start", percent=2, message="Setting up Sonora…")
    emit(type="info", message=f"Runtime: {runtime}")

    uv = ensure_uv(runtime)
    ensure_git()
    ensure_managed_python(uv, runtime)
    py = ensure_venv(uv, runtime)
    install_torch(uv, runtime, py)
    install_backend_deps(uv, runtime, py)

    if args.deps_only:
        write_marker(runtime, py, full=False)
        emit(
            type="progress",
            phase="done",
            percent=100,
            message="Environment ready - Python 3.12 venv + deps installed",
        )
        emit(type="done", ok=True, stage="env")
        return 0

    # UI is the Tauri app — no Vite/React copy under runtime/.
    emit(
        type="progress",
        phase="ui",
        percent=75,
        message="Desktop UI is native Tauri (no separate frontend build)",
    )
    # Voice / STT models are chosen in the first-run onboarding flow after
    # the studio backend starts — not downloaded during env setup.
    skip_model = True if not args.force_model else False
    if args.skip_model:
        skip_model = True
    download_default_model(py, runtime, skip_model)
    write_marker(runtime, py, full=True, set_default_engine=not skip_model)
    emit(type="progress", phase="done", percent=100, message="Setup complete")
    emit(type="done", ok=True, stage="full")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

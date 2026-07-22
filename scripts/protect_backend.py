#!/usr/bin/env python3
"""Compile proprietary Sonora backend sources with Nuitka for release bundles.

What this does
--------------
1. Copies ``runtime/`` -> ``runtime-protected/`` (excluding tests, caches, venvs).
2. Compiles each ``.py`` under the copy (except package ``__init__.py`` stubs)
   into a native extension module (``.pyd`` / ``.so``) via Nuitka ``--mode=module``.
3. Deletes the original ``.py`` sources so the installer never ships readable
   backend logic.

What this does *not* do
-----------------------
- Absolute DRM. Determined reverse engineers can still reverse native code.
- Protect open-source deps in the user venv (torch, fastapi, ...) — those stay
  normal wheels by design.
- Hide the folder from someone who knows where to look (AppData staging still
  exists; the Tauri side only marks it hidden).

Requirements
------------
- Python 3.12 matching the desktop runtime (same ABI as the shipped venv).
- Nuitka + a C compiler (Visual Studio Build Tools on Windows).
- Optional: ``SONORA_SKIP_PROTECT=1`` to copy sources without compiling
  (debug / CI without MSVC).

Usage
-----
    python scripts/protect_backend.py
    python scripts/protect_backend.py --skip-compile   # copy only
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "runtime"
DEST = ROOT / "runtime-protected"

# Never ship these into the protected tree.
SKIP_DIR_NAMES = {
    "__pycache__",
    ".pytest_cache",
    "tests",
    "venv",
    "venv-chatterbox",
    "venv-omnivoice",
    "venv-voxcpm",
    "venv-qwen",
    "models",
    "cache",
    "uploads",
    ".uv-cache",
    "python",
}

# Keep as readable .py (package markers / trivial). Everything else compiles.
KEEP_PY_NAMES = {
    "__init__.py",
}

# Dev-only helpers under backend/scripts/ — never ship (download_models stays).
SKIP_RELEASE_FILES = {
    "fetch_builtin_voices.py",
    "gen_demo_voices.py",
    "gen_demo_voices.ps1",
    "gen_elevenlabs_voices.py",
}


def log(msg: str) -> None:
    print(f"[protect] {msg}", flush=True)


def fail(msg: str, code: int = 1) -> None:
    print(f"[protect] ERROR: {msg}", file=sys.stderr, flush=True)
    raise SystemExit(code)


def should_skip_dir(name: str) -> bool:
    return name in SKIP_DIR_NAMES or name.startswith("venv-")


def copy_runtime() -> None:
    if not SRC.is_dir():
        fail(f"source runtime missing: {SRC}")
    if DEST.exists():
        log(f"removing previous {DEST}")
        shutil.rmtree(DEST)

    def _ignore(dirpath: str, names: list[str]) -> set[str]:
        ignored: set[str] = set()
        for name in names:
            if should_skip_dir(name):
                ignored.add(name)
                continue
            if name in {
                ".desktop-ready",
                ".desktop-env-ready",
                ".last_engine",
                "api_access.json",
                ".bundled-version",
            }:
                ignored.add(name)
                continue
            # Avatar generation prompts — local tooling only, never ship.
            if name.endswith(".prompt.txt"):
                ignored.add(name)
                continue
            # Generation metadata (OpenAI prompts / persona dumps) — CLI only.
            if name == "catalog.json" and Path(dirpath).name == "voice_avatars":
                ignored.add(name)
                continue
            if name in SKIP_RELEASE_FILES:
                ignored.add(name)
        return ignored

    log(f"copying {SRC} -> {DEST}")
    shutil.copytree(SRC, DEST, ignore=_ignore)


def ensure_nuitka(python: Path) -> None:
    check = subprocess.run(
        [str(python), "-c", "import nuitka"],
        capture_output=True,
        text=True,
    )
    if check.returncode == 0:
        log("Nuitka is available")
        return
    log("installing Nuitka into this Python...")
    proc = subprocess.run(
        [str(python), "-m", "pip", "install", "--upgrade", "nuitka", "ordered-set", "zstandard"],
        check=False,
    )
    if proc.returncode != 0:
        fail("failed to install Nuitka (pip)")


def _compile_one(python: Path, py_file: Path) -> Path:
    """Compile a single module; return relative path on success."""
    rel = py_file.relative_to(DEST)
    cmd = [
        str(python),
        "-m",
        "nuitka",
        "--mode=module",
        str(py_file),
        f"--output-dir={py_file.parent}",
        "--remove-output",
        "--no-pyi-file",
        "--assume-yes-for-downloads",
        "--python-flag=no_docstrings",
    ]
    proc = subprocess.run(cmd, cwd=str(DEST), capture_output=True, text=True)
    if proc.returncode != 0:
        detail = (proc.stdout or "") + "\n" + (proc.stderr or "")
        raise RuntimeError(f"Nuitka failed on {rel}:\n{detail}")

    stem = py_file.stem
    siblings = list(py_file.parent.glob(f"{stem}*.pyd")) + list(
        py_file.parent.glob(f"{stem}*.so")
    )
    if not siblings:
        raise RuntimeError(f"Nuitka reported success but no .pyd/.so for {rel}")
    py_file.unlink()
    return rel


def compile_modules(python: Path, jobs: int) -> int:
    py_files = sorted(
        p
        for p in DEST.rglob("*.py")
        if p.name not in KEEP_PY_NAMES
        and "tests" not in p.parts
    )
    if not py_files:
        fail("no Python sources found to compile under runtime-protected")

    jobs = max(1, jobs)
    log(f"compiling {len(py_files)} modules with Nuitka ({jobs} parallel jobs)...")
    compiled = 0
    errors: list[str] = []

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        futures = {pool.submit(_compile_one, python, p): p for p in py_files}
        for fut in as_completed(futures):
            py_file = futures[fut]
            rel = py_file.relative_to(DEST)
            try:
                fut.result()
                compiled += 1
                log(f"  ok [{compiled}/{len(py_files)}] {rel}")
            except Exception as exc:  # noqa: BLE001
                errors.append(str(exc))
                log(f"  FAIL {rel}")

    if errors:
        for err in errors[:3]:
            print(err, file=sys.stderr)
        fail(f"{len(errors)} module(s) failed to compile")

    return compiled


def write_marker(compiled: int, skipped: bool) -> None:
    marker = DEST / ".sonora-protected"
    marker.write_text(
        (
            f"protected=1\n"
            f"skip_compile={1 if skipped else 0}\n"
            f"compiled_modules={compiled}\n"
            f"tool=nuitka\n"
        ),
        encoding="utf-8",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--skip-compile",
        action="store_true",
        help="Copy only (no Nuitka). Also set by SONORA_SKIP_PROTECT=1.",
    )
    parser.add_argument(
        "--python",
        type=Path,
        default=None,
        help="Python interpreter used for Nuitka (default: this process).",
    )
    parser.add_argument(
        "--jobs",
        type=int,
        default=max(1, min(4, (os.cpu_count() or 2) // 2)),
        help="Parallel Nuitka compiles (default: ~half the CPUs, max 4).",
    )
    args = parser.parse_args()

    skip = args.skip_compile or os.environ.get("SONORA_SKIP_PROTECT", "").strip() in {
        "1",
        "true",
        "yes",
    }
    python = Path(args.python) if args.python else Path(sys.executable)

    copy_runtime()

    compiled = 0
    if skip:
        log("SONORA_SKIP_PROTECT / --skip-compile: shipping readable .py (debug only)")
    else:
        ensure_nuitka(python)
        compiled = compile_modules(python, jobs=args.jobs)
        log(f"compiled {compiled} modules; sources removed")

    write_marker(compiled, skipped=skip)
    remaining = list(DEST.rglob("*.py"))
    if not skip:
        leaked = [p for p in remaining if p.name not in KEEP_PY_NAMES]
        if leaked:
            fail(
                "source leak after protect:\n  "
                + "\n  ".join(str(p.relative_to(DEST)) for p in leaked[:20])
            )
    log(f"ready: {DEST}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

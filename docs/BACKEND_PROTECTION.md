# Backend IP protection

Sonora ships a local Python backend. **Readable `.py` sources in AppData are
not acceptable for release builds.** This document describes what we do, what
we do not claim, and how to build a protected installer.

## Reality check

| Approach | Verdict |
|----------|---------|
| Hide / rename the folder | Security theater — Finder/Explorer still reveals it |
| Ship `.pyc` only | Trivial to decompile |
| PyArmor / obfuscators | Raises the bar; routinely bypassed |
| **Nuitka `--module` → `.pyd`** | Best practical open-source option: logic becomes native code |
| Nuitka Commercial | Stronger (constant/data hiding); paid |
| Keep secrets on a server | Only absolute protection for *secrets* — not viable for offline TTS |

Open-source wheels in the user venv (PyTorch, FastAPI, transformers, …) stay
normal packages. Protecting those would break installs and gains nothing — the
IP to protect is **our** orchestration, ASR/TTS glue, and product logic.

## What release builds do

1. `beforeBuildCommand` runs `scripts/prepare-release-runtime.mjs`
2. That runs `scripts/protect_backend.py`, which:
   - copies `runtime/` → `runtime-protected/`
   - compiles each proprietary `.py` (except `__init__.py`) with Nuitka `--module`
   - deletes the `.py` sources
3. Tauri bundles `runtime-protected/` as `runtime/`
4. On first launch (and on version updates), Rust stages that tree into AppData,
   **purges previous app code first** (keeps venv / models / cache), and marks
   the folder **hidden** (casual browsing only — not a lock)

Legacy installs that still have readable `.py` under AppData are restaged when
a protected bundle is detected, even if the version stamp already matched after
an older merge-only copy. Restaging **preserves** `tools/python` (managed
CPython), venvs, and models — never delete those on update.

Entry points use `python -c "from … import main; main()"` because compiled
extension modules cannot be started with `python -m`.

## Build requirements

- Python 3.12 (same major as the desktop managed interpreter)
- [Nuitka](https://nuitka.net/) (auto-installed by the protect script)
- **Visual Studio Build Tools** with the C++ workload (Windows)

```bash
pnpm desktop:build
# or
pnpm protect:backend
pnpm desktop:build
```

### Debug / no MSVC

```bash
# Windows PowerShell
$env:SONORA_SKIP_PROTECT=1
pnpm desktop:build
```

This copies sources into `runtime-protected/` **without** compiling. Use only
for local smoke tests — never for public releases.

## Verify a protected install

After installing a release build, `%LocalAppData%\Sonora\runtime\backend`
should contain `.pyd` files and package `__init__.py` stubs — **not** readable
`app.py`, `cli.py`, engine modules, etc.

## Install layout notes

Only **`scripts/desktop_setup.py`** is bundled for first-run setup.
Build helpers (`release.mjs`, `generate-icons.mjs`, `protect_backend.py`, …)
are **not** shipped. On launch, Sonora deletes any leftover junk under
`scripts/` left behind by older installers / NSIS updates.

- **Nuitka Commercial** — encrypt constants / embed data files
- **Code signing** — already part of the release pipeline; does not hide code
- Do not rely on “bury the folder deeper” as protection

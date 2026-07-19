# Sonora

Windows desktop app by [@fabwaseem](https://github.com/fabwaseem) — **Tauri 2** UI + managed local **Python** backend. Fully offline multi-engine text-to-speech.

## What it does

- Native chrome + studio UI (TTS, player, custom voices, engines)
- **First-run setup** streams live progress while it:
  1. Installs **uv** via winget (no global Python needed)
  2. Uses uv to install a managed **CPython 3.12** into the app folder
  3. Creates `runtime/backend/venv` and a GPU-aware PyTorch wheel
  4. Installs backend requirements
  5. Downloads **Kokoro-82M** (~350 MB) as the default engine
- Starts FastAPI (`:8880`) and talks to it from the native UI

The backend is vendored under `runtime/` and packaged into the installer.

## Requirements

- Windows 10/11 (winget available for first-run setup)
- Node.js 20+ / pnpm (to build the Tauri UI)
- Rust toolchain (for `tauri dev` / `tauri build`)
- NVIDIA driver recommended (CPU works, slower)

No global Python install is required — setup installs uv, then a private Python 3.12 for Sonora only.

## Develop

```bash
pnpm install
pnpm desktop
```

First launch opens the setup wizard. When setup finishes, the studio UI loads against `http://127.0.0.1:8880`.

## Icons

Brand source: `assets/brand/logo.svg`

```bash
pnpm icons
```

Writes Tauri icons under `src-tauri/icons/` plus `public/logo.svg` and `public/favicon.png`.

## Build installer

```bash
pnpm desktop:build
```

NSIS output lands under `src-tauri/target/release/bundle/nsis/`.

## Production releases / auto-update

```bash
pnpm release -- --bump patch --notes "What changed"
```

See [docs/RELEASING.md](docs/RELEASING.md). Installers publish to public [`fabwaseem/sonora-releases`](https://github.com/fabwaseem/sonora-releases).

The installer embeds the Python backend sources + built-in voices. On first launch the runtime is staged into AppData (venv / models stay local and are preserved across app updates).

## Layout

```
sonora/
  assets/brand/        # logo.svg (source of truth)
  src/                 # Tauri UI (setup + studio)
  src-tauri/           # Rust: setup + backend process manager
  scripts/             # desktop_setup.py, icons, release
  runtime/             # Vendored backend + tools
```

## Credit

Built by [@fabwaseem](https://github.com/fabwaseem).

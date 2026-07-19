# Voice Studio runtime (desktop)

Vendored **Python backend** + `tools/` for Voice Studio Desktop.

The UI is the Tauri app in the parent repo (`src/`). There is no Vite/React frontend under this tree — FastAPI serves the API only.

## Layout

```
runtime/
  backend/     # FastAPI + engines (started by Tauri)
  tools/       # envdetect (CUDA → torch wheel tags)
  studio.py    # optional CLI helpers (desktop uses backend.cli)
```

## First-run

`scripts/desktop_setup.py` (from the desktop repo root) creates `backend/venv`, installs torch + deps, and downloads Kokoro. Marker: `backend/.desktop-ready`.

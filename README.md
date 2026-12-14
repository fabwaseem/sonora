<img src="assets/brand/logo.svg" alt="Sonora" width="72" />

# Sonora

A private, fully offline speech studio for Windows: text-to-speech, speech-to-text and system-wide voice dictation, running on your own machine.

**Website:** [sonora-olive.vercel.app](https://sonora-olive.vercel.app/) · **Download:** [latest release](https://github.com/fabwaseem/sonora-releases/releases/latest)

Built with a **Tauri 2** desktop UI and a managed local **Python** (FastAPI) backend. No cloud account, no uploads.

## Related repositories

- [sonora-web](https://github.com/fabwaseem/sonora-web): the marketing site
- [sonora-releases](https://github.com/fabwaseem/sonora-releases): signed installers and auto-update feed

## What it does

- Native studio UI: TTS, player, speech-to-text with optional speaker labels, custom voices, engines
- **Global dictation**: tray + hotkey voice typing into any focused Windows text field
- **First-run setup** streams live progress while it:
    1. Installs **uv** via winget (no global Python needed)
    2. Uses uv to install a managed **CPython 3.12** into the app folder
    3. Creates `runtime/backend/venv` and a GPU-aware PyTorch wheel
    4. Installs backend requirements
- **Onboarding** lets you pick a TTS engine and STT model, download with progress (or continue in the background), then configure dictation
- Starts the FastAPI backend (`:8880`) and talks to it from the native UI

The backend is vendored under `runtime/` and packaged into the installer.

## Requirements

- Windows 10/11 (winget available for first-run setup)
- Node.js 20+ and pnpm (to build the Tauri UI)
- Rust toolchain (for `tauri dev` / `tauri build`)
- NVIDIA driver recommended (CPU works, slower)

No global Python install is required: setup installs uv, then a private Python 3.12 for Sonora only.

## Develop

```bash
pnpm install
pnpm desktop
```

First launch opens the setup wizard, then onboarding (models + dictation). When that finishes, the studio UI loads against `http://127.0.0.1:8880`.

Brand source is `assets/brand/logo.svg`; `pnpm icons` regenerates the Tauri icons under `src-tauri/icons/` plus `public/logo.svg` and `public/favicon.png`.

## Build installer

```bash
pnpm desktop:build
```

Release builds compile the Python backend with Nuitka (native `.pyd` modules); this needs Visual Studio Build Tools. See [docs/BACKEND_PROTECTION.md](docs/BACKEND_PROTECTION.md). NSIS output lands under `src-tauri/target/release/bundle/nsis/`.

For a quick local build without Nuitka:

```powershell
$env:SONORA_SKIP_PROTECT=1
pnpm desktop:build
```

## Releases and auto-update

```bash
pnpm release -- --bump patch --notes "What changed"
```

See [docs/RELEASING.md](docs/RELEASING.md). Installers publish to the public [`fabwaseem/sonora-releases`](https://github.com/fabwaseem/sonora-releases) repo and are signed for the in-app updater. On first launch the runtime is staged into AppData (venv and models stay local and are preserved across app updates).

Updater signing keys are supplied at release time and are not stored in this repository.

## Layout

```
sonora/
  assets/brand/        # logo.svg (source of truth)
  src/                 # Tauri UI (setup + studio)
  src-tauri/           # Rust: setup + backend process manager
  scripts/             # desktop_setup.py, icons, release
  runtime/             # Vendored backend + tools
```

## Roadmap / TODOs

Planned studio features (not shown in the sidebar until they ship). Check items off as they land.

### Global dictation (voice typing) — shipped baseline

- [x] **Tray + close-to-tray** — app stays available from the notification area
- [x] **Global hotkey** — configurable toggle or push-to-talk
- [x] **Anywhere inject** — SendInput / clipboard paste into the focused field
- [x] **Listening overlay** — bottom-center pill on the monitor with the focused window
- [x] **Chunked Whisper dictation** — `POST /api/asr/dictate` + live delta typing
- [x] **Settings → Dictation** — hotkey, model, language, injection, punctuation
- [x] **True streaming ASR** — `POST /api/asr/dictate/stream` SSE token/prefix partials
- [x] **Silero / WebRTC VAD** — dual-threshold energy VAD + hangover; skip silent Whisper
- [x] **UIA ValuePattern inject** — primary path before SendInput/clipboard
- [x] **Floating mic button** — optional always-on-top toggle (DictateAnywhere-style)
- [x] **Word corrections dictionary** — persistent find/replace after each utterance
- [x] **Session history** — searchable log of dictated lines (app + proc timing)
- [x] **Start with Windows** — autostart registry entry
- [x] **Per-app language profiles**

### Speech → text & understanding

- [x] **Speaker diarization** — who spoke when (multi-speaker transcripts)
- [ ] **Word-level timestamps** — tighter alignment for captions / editing
- [ ] **Translate transcript** — STT → another language (offline or optional API)
- [ ] **Live / streaming STT** — continuous mic transcription with partial results
- [ ] **Batch folder STT** — drop a folder of audio/video, queue jobs
- [ ] **Noise / VAD pre-process** — trim silence, optional denoise before Whisper
- [ ] **Punctuation & formatting polish** — smarter paragraph breaks, numbers, names

### Text → speech

- [ ] **SSML / emphasis controls** — pauses, rate, pitch per span
- [ ] **Multi-speaker scripts** — assign voices per line / character
- [ ] **Long-form chaptering** — split novels / scripts into takes automatically
- [ ] **Pronunciation dictionary** — custom IPA / respell for names & brands
- [ ] **Prosody presets** — news, narration, ad, soft read
- [ ] **More TTS engines** — additional offline models + easier engine onboarding
- [ ] **Voice design** — generate / morph voices without a reference clip (where models allow)

### Voice & audio tools

- [ ] **Voice changer** — real-time or file-based conversion
- [ ] **Dubbing studio** — align translation + TTS to video timeline, export mix
- [ ] **Text to SFX** — generate sound effects from prompts
- [ ] **Voice cloning quality kit** — guided recording, SNR check, sample tips
- [ ] **Audio cleanup** — denoise, normalize, EQ presets for takes
- [ ] **Stem / music ducking** — mix speech over bed tracks with auto-duck

### Editing, captions & export

- [ ] **Caption editor** — edit SRT/VTT segments in-app, re-time drag
- [ ] **Burn-in / soft subtitles** — export video with captions
- [ ] **Script ↔ audio sync view** — highlight text while playing
- [ ] **Project / library** — named projects, tags, search across takes
- [ ] **Batch export** — WAV/MP3/FLAC, loudness targets (e.g. −16 LUFS)
- [ ] **Clipboard & share actions** — copy audio file, open containing folder

### Player & workflow

- [ ] **A/B compare takes** — flip between generations for the same line
- [ ] **Markers & regions** — bookmark bad takes, loop fix regions
- [ ] **Playlist / episode assembler** — stitch takes into a single export
- [ ] **Hotkeys** — generate, play/pause, next take, push to STT

### App platform

- [ ] **Settings → General** — paths, GPU/CPU preference, cache clear
- [ ] **Model hub UX** — filters by size/lang/license, disk usage dashboard
- [ ] **macOS / Linux builds** — parity with Windows installer story
- [ ] **Plugin / engine SDK** — document how to add a new TTS/ASR worker
- [ ] **Accessibility** — screen reader labels, high-contrast, keyboard-first studio

## License

[MIT](LICENSE)

Built by [Waseem Anjum](https://fabwaseem.com).

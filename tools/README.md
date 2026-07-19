# Sonora utility scripts

Dev-only tooling. **Not bundled** into the desktop app install.

| Script | Purpose |
| ------ | ------- |
| `build_voices_catalog.py` | Write `data/voices_catalog.json` (library + engine catalogs) |
| `gen_voice_samples.py` | Synthesize listen WAVs → `runtime/backend/voice_samples/` |
| `gen_voice_avatars.py` | Generate Sonora-themed avatars via OpenAI **GPT Image 2** |

## Setup

```bash
# From repo root — uses the backend venv if present
runtime\backend\venv\Scripts\python.exe -m pip install -r tools/requirements.txt
```

Put your key in the repo-root `.env` (already gitignored):

```
OPENAI_API_KEY=sk-...
```

## Typical flow

```bash
cd tools

# 1) Refresh the master voice list
..\runtime\backend\venv\Scripts\python.exe build_voices_catalog.py

# 2) Preview one avatar (review before batching)
..\runtime\backend\venv\Scripts\python.exe gen_voice_avatars.py --only af_heart

# 3) After approval, generate the rest (~2–3 min each; ~80 voices ≈ a few hours)
..\runtime\backend\venv\Scripts\python.exe -u gen_voice_avatars.py --skip-existing

# 4) (Optional) Re-synth listen clips
..\runtime\backend\venv\Scripts\python.exe gen_voice_samples.py --engine kokoro
```

Outputs land in `runtime/backend/voice_avatars/<engine|library>/<id>.jpg`
(256×256 JPEG by default). The app serves them at `GET /api/voices/{id}/avatar`
when `has_avatar` is true.

**Why generation is slow:** OpenAI GPT Image still has to invent the full
portrait server-side (~30–120s). File size/format only affect storage after
that. Use `--quality medium` (default) or `--quality low` for faster API
turns; `--reencode-only` shrinks existing files with no API calls.

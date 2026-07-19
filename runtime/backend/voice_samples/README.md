# Pre-rendered listen clips for engine catalog voices (Kokoro / Qwen).

Layout:

```
voice_samples/
  kokoro/<voice_id>.wav
  qwen/<voice_id>.wav
```

Generate / refresh with the **dev utility** (not part of the app bundle):

```bash
# from repo tools/
..\runtime\backend\venv\Scripts\python.exe gen_voice_samples.py
..\runtime\backend\venv\Scripts\python.exe gen_voice_samples.py --engine kokoro
..\runtime\backend\venv\Scripts\python.exe gen_voice_samples.py --only af_heart,Vivian --force
```

See `tools/README.md`.

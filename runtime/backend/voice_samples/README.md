# Engine voice listen samples

Pre-rendered WAVs for **Kokoro** and **Qwen** catalog speakers so Preview /
Download work the same as custom clone voices.

Layout:

```
voice_samples/
  kokoro/<voice_id>.wav
  qwen/<voice_id>.wav
```

Generate (from `runtime/`, main backend venv):

```bash
python -m backend.scripts.gen_engine_voice_samples
# or
python studio.py gen-voice-samples
```

Requires Kokoro weights in the main env, and for Qwen: `install-qwen` +
downloaded CustomVoice weights. Samples mention Sonora in the spoken line.

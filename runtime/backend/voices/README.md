# Built-in voices

Reference clips used as voice-conditioning audio for cloning engines
(VibeVoice, Chatterbox, OmniVoice, VoxCPM, …). Clean mono speech, ~7–15 s.

## Shipped library

| ID | Name | Notes |
| ---- | ---- | ----- |
| `en_Amelia` / `en_Mike` | Amelia, Mike | Legacy studio demos |
| `en_*` (28) | Linda, Phil, Cori, … | CC0 LibriVox excerpts via [voice-zero](https://github.com/OwenTyme/voice-zero) |

See `ATTRIBUTION.md` for reader / source credits. **Do not** ship copyrighted
or commercial TTS samples as built-ins.

## Refresh / rebuild

From `runtime/` (needs `ffmpeg` + network):

```bash
python -m backend.scripts.fetch_builtin_voices
```

That removes `ur_Hamza` if present, downloads the curated CC0 set, and
rewrites `voices.json` (keeping Amelia/Mike when their files exist).

## Adding your own

1. Drop a clean 7–20 s mono WAV/MP3/FLAC here as `<lang>_<Name>.mp3`.
2. Optionally add a `voices.json` entry with `name`, `gender`, `language`.
3. Restart the backend.

UI uploads go to `../uploads/` and stay deletable.

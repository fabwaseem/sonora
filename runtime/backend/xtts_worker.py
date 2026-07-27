#!/usr/bin/env python3
"""XTTS worker — runs INSIDE backend/venv-xtts.

Uses stock Coqui `coqui/XTTS-v2` (CPML) for multilingual zero-shot cloning.

Speaks newline-delimited JSON on stdin/stdout. The parent process
(backend/core/engines/xtts_engine.py) drives it. All human-readable
logging goes to STDERR so it never corrupts the stdout protocol.

Protocol (one JSON object per line):
  stdin  {"op":"load","device":"cuda","model_id":"coqui/XTTS-v2"}
         {"op":"synth","text":..,"out_wav":<path>,"ref_audio":<path>,
          "language":"en","speed":1.0?}
         {"op":"shutdown"}
  stdout {"ok":true,"device":..}                                      (load)
         {"ok":true,"sample_rate":24000,"duration_sec":..,"inference_ms":..}
         {"ok":false,"error":".."}

Audio is written to out_wav (16-bit PCM mono WAV at 24 kHz).
"""

from __future__ import annotations

import json
import os
import sys
import time
import wave
from pathlib import Path

# Protocol output. main() replaces this with the REAL stdout and points fd 1
# at stderr so model-load/tqdm noise can't corrupt the JSON stream.
_OUT = sys.stdout

_DEFAULT_MODEL_ID = "coqui/XTTS-v2"

# Official stock XTTS-v2 language ids (no Urdu fine-tune).
_XTTS_LANGS = frozenset(
    {
        "en",
        "es",
        "fr",
        "de",
        "it",
        "pt",
        "pl",
        "tr",
        "ru",
        "nl",
        "cs",
        "ar",
        "zh-cn",
        "ja",
        "hu",
        "ko",
        "hi",
    }
)

SAMPLE_RATE = 24000

# Keep worker errors short enough for the UI / HTTP clients.
_MAX_ERROR_CHARS = 800


def _log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def _reply(obj: dict) -> None:
    err = obj.get("error")
    if isinstance(err, str) and len(err) > _MAX_ERROR_CHARS:
        obj = {**obj, "error": err[:_MAX_ERROR_CHARS].rstrip() + "…"}
    _OUT.write(json.dumps(obj) + "\n")
    _OUT.flush()


def _patch_torchaudio_load() -> None:
    """Use soundfile for torchaudio.load — torchcodec needs FFmpeg *shared*
    DLLs on Windows; winget's common full_build is static-only and breaks
    speaker-wav loading even when `torchcodec` itself is installed.
    """
    import numpy as np
    import soundfile as sf
    import torch
    import torchaudio

    def _load(uri, *args, **kwargs):  # noqa: ANN001, ARG001
        path = os.fspath(uri)
        data, sr = sf.read(path, dtype="float32", always_2d=True)
        # soundfile: (frames, channels) → torchaudio: (channels, frames)
        audio = torch.from_numpy(np.ascontiguousarray(data.T))
        return audio, int(sr)

    torchaudio.load = _load  # type: ignore[method-assign]
    _log("[xtts-worker] patched torchaudio.load → soundfile (no FFmpeg/torchcodec IO)")


def _norm_device(device: str | None) -> str:
    d = (device or "auto").lower()
    if d == "auto":
        try:
            import torch

            d = "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:  # noqa: BLE001
            d = "cpu"
    if d == "cuda":
        return "cuda"
    return d


def _normalize_language(value: str | None) -> str:
    raw = (value or "en").strip().lower().replace("_", "-")
    if raw in ("zh", "zh-cn", "zh-hans", "cmn"):
        return "zh-cn"
    if raw in ("pt-br", "pt-pt"):
        return "pt"
    if raw.startswith("en"):
        return "en"
    primary = raw.split("-", 1)[0]
    if raw in _XTTS_LANGS:
        return raw
    if primary in _XTTS_LANGS:
        return primary
    _log(f"[xtts-worker] unsupported language {value!r}; falling back to en")
    return "en"


def _find_hf_snapshot(model_id: str) -> Path | None:
    """Locate a local HF hub snapshot for model_id (if pre-downloaded)."""
    try:
        from huggingface_hub import snapshot_download

        path = snapshot_download(repo_id=model_id, local_files_only=True)
        p = Path(path)
        if (p / "config.json").is_file():
            return p
    except Exception:  # noqa: BLE001
        pass
    return None


class _Worker:
    def __init__(self) -> None:
        self._tts = None
        self._device = "cpu"
        self._model_id = _DEFAULT_MODEL_ID

    def handle(self, req: dict) -> dict:
        op = req.get("op")
        if op == "load":
            return self._load(req)
        if op == "synth":
            return self._synth(req)
        if op == "shutdown":
            self._tts = None
            return {"ok": True}
        return {"ok": False, "error": f"unknown op: {op!r}"}

    def _load(self, req: dict) -> dict:
        os.environ.setdefault("COQUI_TOS_AGREED", "1")
        device = _norm_device(req.get("device"))
        model_id = (req.get("model_id") or _DEFAULT_MODEL_ID).strip()
        # Migrated installs may still pass the removed Urdu-FT id.
        if "urdu" in model_id.lower():
            model_id = _DEFAULT_MODEL_ID
        self._model_id = model_id
        try:
            _patch_torchaudio_load()
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"torchaudio patch failed: {exc}"}

        local = _find_hf_snapshot(model_id)
        try:
            from TTS.api import TTS

            if local is not None:
                _log(f"[xtts-worker] loading local snapshot {local}")
                config = local / "config.json"
                self._tts = TTS(
                    model_path=str(local),
                    config_path=str(config) if config.is_file() else None,
                    progress_bar=False,
                )
            else:
                _log(
                    "[xtts-worker] loading tts_models/multilingual/"
                    "multi-dataset/xtts_v2"
                )
                self._tts = TTS(
                    model_name="tts_models/multilingual/multi-dataset/xtts_v2",
                    progress_bar=False,
                )
            if device == "cuda":
                self._tts.to("cuda")
            self._device = device
        except Exception as exc:  # noqa: BLE001
            self._tts = None
            return {"ok": False, "error": f"load failed: {exc}"}
        _log(f"[xtts-worker] model loaded on {device}")
        return {"ok": True, "device": device, "mode": "api", "model_id": model_id}

    def _synth(self, req: dict) -> dict:
        if self._tts is None:
            return {"ok": False, "error": "model not loaded"}
        text = (req.get("text") or "").strip()
        out_wav = req.get("out_wav")
        ref = req.get("ref_audio")
        if not text:
            return {"ok": False, "error": "text must be non-empty"}
        if not out_wav:
            return {"ok": False, "error": "out_wav required"}
        if not ref:
            return {"ok": False, "error": "XTTS clone requires ref_audio"}
        if not Path(ref).is_file():
            return {"ok": False, "error": f"ref_audio not found: {ref}"}

        language = _normalize_language(req.get("language"))
        speed = req.get("speed")
        t0 = time.perf_counter()
        try:
            kwargs: dict = {
                "text": text,
                "file_path": out_wav,
                "speaker_wav": ref,
                "language": language,
                "split_sentences": True,
            }
            if speed is not None:
                try:
                    s = float(speed)
                    if abs(s - 1.0) > 1e-3:
                        kwargs["speed"] = s
                except (TypeError, ValueError):
                    pass
            try:
                self._tts.tts_to_file(**kwargs)
            except TypeError:
                self._tts.tts_to_file(
                    text=text,
                    file_path=out_wav,
                    speaker_wav=ref,
                    language=language,
                    split_sentences=True,
                )
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"generate failed: {exc}"}

        inference_ms = int((time.perf_counter() - t0) * 1000)
        try:
            with wave.open(out_wav, "rb") as w:
                frames = w.getnframes()
                rate = w.getframerate() or SAMPLE_RATE
                duration = float(frames) / float(rate)
                sr = int(rate)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"read wav failed: {exc}"}
        return {
            "ok": True,
            "sample_rate": sr,
            "duration_sec": duration,
            "inference_ms": inference_ms,
        }


def main() -> int:
    global _OUT
    _OUT = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
    try:
        os.dup2(2, 1)
    except OSError:
        pass
    sys.stdout = sys.stderr

    worker = _Worker()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            _reply({"ok": False, "error": f"bad json: {exc}"})
            continue
        try:
            resp = worker.handle(req)
        except Exception as exc:  # noqa: BLE001
            resp = {"ok": False, "error": f"worker exception: {exc}"}
        _reply(resp)
        if req.get("op") == "shutdown":
            break
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

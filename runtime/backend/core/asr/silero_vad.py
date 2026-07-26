"""Silero VAD for dictation — torch-hub model with energy fallback.

Defaults aligned with OpenWhispr whisperVad.json / ONNX live gate:
  threshold 0.5, min_speech 250ms, min_silence 200ms, pad 100ms.
"""

from __future__ import annotations

import logging
import threading
from typing import Any

import numpy as np

log = logging.getLogger(__name__)

_SAMPLE_RATE = 16000
_LOCK = threading.Lock()
_MODEL: Any = None
_GET_SPEECH_TIMESTAMPS: Any = None
_LOAD_FAILED = False


def _ensure_model() -> bool:
    global _MODEL, _GET_SPEECH_TIMESTAMPS, _LOAD_FAILED
    if _MODEL is not None:
        return True
    if _LOAD_FAILED:
        return False
    with _LOCK:
        if _MODEL is not None:
            return True
        if _LOAD_FAILED:
            return False
        try:
            import torch

            model, utils = torch.hub.load(
                repo_or_dir="snakers4/silero-vad",
                model="silero_vad",
                force_reload=False,
                trust_repo=True,
                verbose=False,
            )
            get_speech_timestamps = utils[0]
            _MODEL = model
            _GET_SPEECH_TIMESTAMPS = get_speech_timestamps
            log.info("Silero VAD loaded via torch.hub")
            return True
        except Exception as exc:  # noqa: BLE001
            _LOAD_FAILED = True
            log.warning("Silero VAD unavailable (%s); using energy gate", exc)
            return False


def speech_timestamps(
    wav: np.ndarray,
    *,
    sample_rate: int = _SAMPLE_RATE,
    threshold: float = 0.5,
    min_speech_ms: int = 250,
    min_silence_ms: int = 200,
    speech_pad_ms: int = 100,
    max_speech_s: float = 30.0,
) -> list[dict[str, int]]:
    """Return Silero speech windows as [{start, end}] in samples."""
    if wav is None or len(wav) == 0:
        return []
    audio = np.asarray(wav, dtype=np.float32).reshape(-1)
    if not _ensure_model():
        return _energy_timestamps(
            audio,
            sample_rate=sample_rate,
            min_speech_ms=min_speech_ms,
            min_silence_ms=min_silence_ms,
            speech_pad_ms=speech_pad_ms,
        )

    import torch

    # Contiguous float32 CPU tensor — Silero rejects odd dtypes / non-tensor inputs.
    audio_f32 = np.ascontiguousarray(audio, dtype=np.float32)
    tensor = torch.from_numpy(audio_f32)
    try:
        stamps = _GET_SPEECH_TIMESTAMPS(
            tensor,
            _MODEL,
            sampling_rate=int(sample_rate),
            threshold=float(threshold),
            min_speech_duration_ms=int(min_speech_ms),
            min_silence_duration_ms=int(min_silence_ms),
            speech_pad_ms=int(speech_pad_ms),
            max_speech_duration_s=float(max_speech_s),
            return_seconds=False,
        )
    except Exception as exc:  # noqa: BLE001
        log.debug("Silero timestamps failed: %s", exc)
        return _energy_timestamps(
            audio,
            sample_rate=sample_rate,
            min_speech_ms=min_speech_ms,
            min_silence_ms=min_silence_ms,
            speech_pad_ms=speech_pad_ms,
        )
    out: list[dict[str, int]] = []
    for s in stamps or []:
        start = int(s.get("start", 0))
        end = int(s.get("end", 0))
        if end > start:
            out.append({"start": start, "end": end})
    return out


def speech_stats(
    wav: np.ndarray,
    *,
    sample_rate: int = _SAMPLE_RATE,
) -> tuple[float, float, float]:
    """Return (rms, speech_ratio, speech_sec) using Silero when available."""
    audio = np.asarray(wav, dtype=np.float32).reshape(-1)
    if len(audio) == 0:
        return 0.0, 0.0, 0.0
    rms = float(np.sqrt(np.mean(np.square(audio))))
    stamps = speech_timestamps(audio, sample_rate=sample_rate)
    if not stamps:
        return rms, 0.0, 0.0
    speech_samples = sum(s["end"] - s["start"] for s in stamps)
    speech_ratio = min(1.0, speech_samples / max(1, len(audio)))
    speech_sec = speech_samples / float(sample_rate)
    return rms, float(speech_ratio), float(speech_sec)


def trim_to_speech(
    wav: np.ndarray,
    *,
    sample_rate: int = _SAMPLE_RATE,
    pad_ms: int = 100,
) -> np.ndarray:
    """Keep speech islands (+ pad); return original if no speech found."""
    audio = np.asarray(wav, dtype=np.float32).reshape(-1)
    stamps = speech_timestamps(audio, sample_rate=sample_rate, speech_pad_ms=pad_ms)
    if not stamps:
        return audio
    pad = int(sample_rate * pad_ms / 1000)
    start = max(0, stamps[0]["start"] - pad)
    end = min(len(audio), stamps[-1]["end"] + pad)
    if end <= start:
        return audio
    return audio[start:end].copy()


def has_speech(
    wav: np.ndarray,
    *,
    sample_rate: int = _SAMPLE_RATE,
    min_speech_sec: float = 0.18,
    min_ratio: float = 0.05,
) -> bool:
    rms, ratio, speech_sec = speech_stats(wav, sample_rate=sample_rate)
    if rms < 0.002:
        return False
    return speech_sec >= min_speech_sec or ratio >= min_ratio


def _energy_timestamps(
    audio: np.ndarray,
    *,
    sample_rate: int,
    min_speech_ms: int,
    min_silence_ms: int,
    speech_pad_ms: int,
) -> list[dict[str, int]]:
    """Fallback dual-threshold energy VAD (OpenWhispr speech-gate style)."""
    if len(audio) == 0:
        return []
    frame = max(1, int(sample_rate * 0.02))  # 20ms
    speech_on = 0.024
    speech_off = 0.014
    min_speech = int(sample_rate * min_speech_ms / 1000)
    min_silence = int(sample_rate * min_silence_ms / 1000)
    pad = int(sample_rate * speech_pad_ms / 1000)

    in_speech = False
    speech_run = 0
    silence_run = 0
    start = 0
    regions: list[tuple[int, int]] = []

    for i in range(0, len(audio), frame):
        chunk = audio[i : i + frame]
        if not len(chunk):
            break
        rms = float(np.sqrt(np.mean(np.square(chunk))))
        thresh = speech_off if in_speech else speech_on
        if rms >= thresh:
            silence_run = 0
            if not in_speech:
                speech_run += len(chunk)
                if speech_run >= min_speech:
                    in_speech = True
                    start = max(0, i + len(chunk) - speech_run - pad)
            else:
                speech_run += len(chunk)
        else:
            speech_run = 0
            if in_speech:
                silence_run += len(chunk)
                if silence_run >= min_silence:
                    end = min(len(audio), i + pad)
                    regions.append((start, end))
                    in_speech = False
                    silence_run = 0
    if in_speech:
        regions.append((start, len(audio)))

    return [{"start": a, "end": b} for a, b in regions if b > a]

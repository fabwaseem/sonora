"""Dictate audio frontend: optional DeepFilterNet denoise + Silero trim."""

from __future__ import annotations

import logging
from typing import Any

import numpy as np

log = logging.getLogger(__name__)

_DF_MODEL: Any = None
_DF_STATE: Any = None
_DF_FAILED = False


def deepfilter_available() -> bool:
    try:
        import df  # noqa: F401

        return True
    except Exception:  # noqa: BLE001
        return False


def _ensure_deepfilter() -> bool:
    global _DF_MODEL, _DF_STATE, _DF_FAILED
    if _DF_MODEL is not None:
        return True
    if _DF_FAILED:
        return False
    try:
        from df.enhance import init_df

        model, df_state, _ = init_df()
        _DF_MODEL = model
        _DF_STATE = df_state
        log.info("DeepFilterNet ready for dictate denoise")
        return True
    except Exception as exc:  # noqa: BLE001
        _DF_FAILED = True
        log.info("DeepFilterNet unavailable (%s)", exc)
        return False


def denoise_deepfilter(
    wav: np.ndarray,
    sample_rate: int = 16000,
) -> np.ndarray:
    """Denoise mono PCM. Returns original on any failure."""
    audio = np.asarray(wav, dtype=np.float32).reshape(-1)
    if len(audio) < sample_rate * 0.1:
        return audio
    if not _ensure_deepfilter():
        return audio
    try:
        from df.enhance import enhance
        import torch

        # DeepFilterNet expects its native sample rate (usually 48k).
        df_sr = int(getattr(_DF_STATE, "sr", 48000) or 48000)
        if sample_rate != df_sr:
            import librosa

            work = librosa.resample(audio, orig_sr=sample_rate, target_sr=df_sr)
        else:
            work = audio
        tensor = torch.from_numpy(work).float().unsqueeze(0)
        enhanced = enhance(_DF_MODEL, _DF_STATE, tensor)
        out = enhanced.detach().cpu().numpy().reshape(-1)
        if sample_rate != df_sr:
            import librosa

            out = librosa.resample(out, orig_sr=df_sr, target_sr=sample_rate)
        return np.asarray(out, dtype=np.float32)
    except Exception as exc:  # noqa: BLE001
        log.debug("DeepFilterNet enhance failed: %s", exc)
        return audio


def prepare_dictate_wav(
    wav: np.ndarray,
    *,
    sample_rate: int = 16000,
    denoise: bool = False,
    silero_trim: bool = True,
) -> np.ndarray:
    """Apply optional denoise + Silero speech trim before ASR.

    Does not hard-reject silence here — engines still run their dictate gate.
    Empty-ish trims fall back to the original clip so short mid-ticks survive.
    Never raises — frontend failures must not break dictation.
    """
    audio = np.asarray(wav, dtype=np.float32).reshape(-1)
    try:
        if denoise:
            audio = denoise_deepfilter(audio, sample_rate)
        if silero_trim and len(audio) > int(sample_rate * 0.2):
            from ..core.asr.silero_vad import trim_to_speech

            trimmed = trim_to_speech(audio, sample_rate=sample_rate)
            # Keep original when Silero finds nothing (avoid wiping short ticks).
            if len(trimmed) >= int(sample_rate * 0.12):
                audio = trimmed
    except Exception as exc:  # noqa: BLE001
        log.warning("audio frontend skipped (%s)", exc)
    return audio

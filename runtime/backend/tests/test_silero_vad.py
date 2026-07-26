"""Silero VAD energy-fallback tests (no torch.hub required)."""

from __future__ import annotations

import numpy as np

from backend.core.asr.silero_vad import (
    _energy_timestamps,
    speech_stats,
    trim_to_speech,
)


def test_energy_timestamps_finds_speech_island():
    sr = 16000
    silence = np.zeros(sr, dtype=np.float32)
    speech = (np.random.randn(sr).astype(np.float32) * 0.1)
    wav = np.concatenate([silence, speech, silence])
    stamps = _energy_timestamps(
        wav,
        sample_rate=sr,
        min_speech_ms=250,
        min_silence_ms=200,
        speech_pad_ms=100,
    )
    assert stamps
    assert stamps[0]["end"] > stamps[0]["start"]


def test_trim_to_speech_keeps_content():
    sr = 16000
    silence = np.zeros(int(sr * 0.5), dtype=np.float32)
    speech = (np.random.randn(sr).astype(np.float32) * 0.15)
    wav = np.concatenate([silence, speech, silence])
    trimmed = trim_to_speech(wav, sample_rate=sr)
    assert len(trimmed) < len(wav)
    assert len(trimmed) > sr * 0.5


def test_speech_stats_on_silence():
    wav = np.zeros(16000, dtype=np.float32)
    rms, ratio, sec = speech_stats(wav)
    assert rms < 0.001
    assert ratio == 0.0
    assert sec == 0.0

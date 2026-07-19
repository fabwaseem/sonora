"""VoiceRegistry engine listen-sample enrichment."""

from __future__ import annotations

import struct
import sys
import wave
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from backend.services.voices import VoiceInfo, VoiceRegistry  # noqa: E402


def _write_silent_wav(path: Path, *, seconds: float = 0.25, sr: int = 24000) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    n = int(sr * seconds)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(struct.pack("<" + "h" * n, *([0] * n)))


def test_engine_sample_enriches_list_and_get(tmp_path: Path):
    voices = tmp_path / "voices"
    uploads = tmp_path / "uploads"
    samples = tmp_path / "voice_samples"
    voices.mkdir()
    uploads.mkdir()
    sample = samples / "kokoro" / "af_heart.wav"
    _write_silent_wav(sample)

    reg = VoiceRegistry(voices, uploads, voice_samples_dir=samples)
    reg.register_engine_voices(
        "kokoro",
        [
            VoiceInfo(
                id="af_heart",
                name="Heart",
                gender="woman",
                language="en-us",
                source="builtin",
                sample_rate=24000,
            ),
            VoiceInfo(
                id="af_alloy",
                name="Alloy",
                gender="woman",
                language="en-us",
                source="builtin",
                sample_rate=24000,
            ),
        ],
    )

    listed = {v.id: v for v in reg.list()}
    assert listed["af_heart"].size_bytes and listed["af_heart"].size_bytes > 0
    assert listed["af_heart"].duration_sec and listed["af_heart"].duration_sec > 0
    assert listed["af_alloy"].size_bytes is None

    path = reg.get("af_heart")
    assert path == sample.resolve()


def test_avatar_attachment(tmp_path: Path):
    voices = tmp_path / "voices"
    uploads = tmp_path / "uploads"
    avatars = tmp_path / "voice_avatars"
    voices.mkdir()
    uploads.mkdir()
    portrait = avatars / "kokoro" / "af_heart.jpg"
    portrait.parent.mkdir(parents=True)
    portrait.write_bytes(b"\xff\xd8\xfffakejpeg")

    reg = VoiceRegistry(voices, uploads, voice_avatars_dir=avatars)
    reg.register_engine_voices(
        "kokoro",
        [
            VoiceInfo(
                id="af_heart",
                name="Heart",
                gender="woman",
                language="en-us",
                source="builtin",
            ),
            VoiceInfo(
                id="af_alloy",
                name="Alloy",
                gender="woman",
                language="en-us",
                source="builtin",
            ),
        ],
    )
    listed = {v.id: v for v in reg.list()}
    assert listed["af_heart"].has_avatar is True
    assert listed["af_alloy"].has_avatar is False
    assert reg.get_avatar("af_heart") == portrait.resolve()


def test_list_file_voices_includes_engine_samples(tmp_path: Path):
    voices = tmp_path / "voices"
    uploads = tmp_path / "uploads"
    samples = tmp_path / "voice_samples"
    voices.mkdir()
    uploads.mkdir()
    _write_silent_wav(samples / "qwen" / "Vivian.wav")

    reg = VoiceRegistry(voices, uploads, voice_samples_dir=samples)
    reg.register_engine_voices(
        "qwen",
        [
            VoiceInfo(
                id="Vivian",
                name="Vivian",
                gender="woman",
                language="zh",
                source="builtin",
            )
        ],
    )
    files = reg.list_file_voices()
    assert any(info.id == "Vivian" and info.engine == "qwen" for info, _ in files)

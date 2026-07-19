"""Avatar optimize + upload attachment."""

from __future__ import annotations

import io
import sys
from pathlib import Path

import wave
import struct

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from backend.services.avatars import optimize_avatar_image, write_upload_avatar  # noqa: E402
from backend.services.voices import VoiceRegistry  # noqa: E402


def _tiny_png() -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (64, 48), color=(40, 120, 200)).save(buf, format="PNG")
    return buf.getvalue()


def _silent_wav(path: Path, *, seconds: float = 1.2, sr: int = 24000) -> None:
    n = int(sr * seconds)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(struct.pack("<" + "h" * n, *([0] * n)))


def test_optimize_avatar_square_jpeg():
    raw = _tiny_png()
    out = optimize_avatar_image(raw)
    assert out[:2] == b"\xff\xd8"
    from PIL import Image

    with Image.open(io.BytesIO(out)) as im:
        assert im.size == (256, 256)
        assert im.format == "JPEG"


def test_save_upload_with_avatar(tmp_path: Path):
    voices = tmp_path / "voices"
    uploads = tmp_path / "uploads"
    avatars = tmp_path / "voice_avatars"
    voices.mkdir()
    uploads.mkdir()
    reg = VoiceRegistry(voices, uploads, voice_avatars_dir=avatars)

    wav = io.BytesIO()
    # write via temp file then bytes
    tmp = tmp_path / "clip.wav"
    _silent_wav(tmp)
    info = reg.save_upload(
        tmp.read_bytes(),
        "clip.wav",
        name="Maya",
        gender="woman",
        language="en",
        avatar_bytes=_tiny_png(),
    )
    assert info.has_avatar is True
    dest = avatars / "upload" / f"{info.id}.jpg"
    assert dest.is_file()
    assert dest.stat().st_size > 0

    listed = {v.id: v for v in reg.list()}
    assert listed[info.id].has_avatar is True

    reg.clear_avatar(info.id)
    assert not dest.is_file()
    assert {v.id: v for v in reg.list()}[info.id].has_avatar is False

"""media_audio helpers — video soundtrack extraction + format allowlists."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest import mock

import numpy as np
import pytest
import soundfile as sf

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from backend.core.exceptions import BackendError, TranscriptionCancelled  # noqa: E402
from backend.services import media_audio as ma  # noqa: E402


def test_allowed_ext_covers_common_video():
    for ext in (".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v"):
        assert ext in ma.ALLOWED_EXT
        assert ma.is_video_ext(ext)


def test_audio_ext_still_allowed():
    for ext in (".wav", ".mp3", ".flac", ".ogg", ".m4a"):
        assert ext in ma.ALLOWED_EXT
        assert not ma.is_video_ext(ext)


def test_load_wav_via_librosa_path(tmp_path: Path):
    p = tmp_path / "a.wav"
    sf.write(p, np.zeros(8000, dtype=np.float32), 16000)
    wav = ma.load_mono_16k(p)
    assert wav.dtype == np.float32
    assert wav.ndim == 1
    assert wav.size == 8000


def test_rejects_unknown_extension(tmp_path: Path):
    p = tmp_path / "doc.pdf"
    p.write_bytes(b"%PDF")
    with pytest.raises(BackendError) as e:
        ma.load_mono_16k(p)
    assert e.value.http_status == 400
    assert "unsupported" in e.value.message.lower()


def test_video_uses_ffmpeg_extract(tmp_path: Path):
    fake_video = tmp_path / "clip.mp4"
    fake_video.write_bytes(b"not-a-real-mp4")
    out_pcm = np.zeros(16000, dtype=np.float32)

    def fake_extract(path, out_wav, cancel_check=None):
        sf.write(out_wav, out_pcm, 16000)

    with mock.patch.object(ma, "_run_ffmpeg_extract", side_effect=fake_extract):
        wav = ma.load_mono_16k(fake_video)
    assert wav.size == 16000


def test_ffmpeg_cancel_kills_process(tmp_path: Path):
    fake_video = tmp_path / "clip.mp4"
    fake_video.write_bytes(b"x")

    class _Proc:
        def __init__(self):
            self.returncode = None
            self.stderr = mock.Mock()
            self.stderr.read.return_value = b""
            self._n = 0
            self.killed = False

        def poll(self):
            self._n += 1
            return None if self._n < 3 else 0

        def kill(self):
            self.killed = True
            self.returncode = -9

        def wait(self, timeout=None):
            return self.returncode

    proc = _Proc()

    def cancel_once():
        # Fire cancel on second poll loop.
        if proc._n >= 1:
            raise TranscriptionCancelled("Transcription cancelled")

    with (
        mock.patch.object(ma, "resolve_ffmpeg", return_value="ffmpeg"),
        mock.patch("subprocess.Popen", return_value=proc),
    ):
        with pytest.raises(TranscriptionCancelled):
            ma._run_ffmpeg_extract(fake_video, tmp_path / "out.wav", cancel_check=cancel_once)
    assert proc.killed is True


def test_transcribe_accepts_video_extension(tmp_path: Path):
    """AsrService allowlist includes video; stub decode via patched loader."""
    from backend.core.gpu_gate import GpuGate
    from backend.services.asr_cache import AsrCache
    from backend.services.transcribe import AsrService
    from backend.tests.test_transcribe import _StubAsr

    fake = tmp_path / "talk.mp4"
    fake.write_bytes(b"fake-video-bytes")

    class Eng(_StubAsr):
        display_name = "stub"
        description = ""
        license = ""
        model_url = ""

    svc = AsrService(
        engine=Eng(),
        gate=GpuGate(timeout_s=10),
        cache=AsrCache(tmp_path / "c"),
    )

    with mock.patch(
        "backend.services.transcribe.load_mono_16k",
        return_value=np.zeros(16000, dtype=np.float32),
    ):
        r = svc.transcribe_file(str(fake), language=None, timestamps=False)
    assert r.text == "hello world"
    assert r.cache_hit is False


def test_status_lists_video_formats(tmp_path: Path):
    from backend.core.gpu_gate import GpuGate
    from backend.services.transcribe import AsrService
    from backend.tests.test_transcribe import _StubAsr

    class Eng(_StubAsr):
        display_name = "stub"
        description = ""
        license = ""
        model_url = ""

    st = AsrService(engine=Eng(), gate=GpuGate(timeout_s=10)).status()
    assert ".mp4" in st["video_formats"]
    assert ".wav" in st["supported_formats"]
    assert st["max_upload_mb"] >= 100

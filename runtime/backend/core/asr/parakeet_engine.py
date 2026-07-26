"""NVIDIA Parakeet / Nemotron ASR via sherpa-onnx.

Offline (Parakeet TDT) for batch/dictate; online (Nemotron 560ms) for
streaming partials. Models download from k2-fsa sherpa-onnx releases into
the Sonora cache — no HuggingFace snapshot.
"""

from __future__ import annotations

import logging
import tarfile
import time
import urllib.request
from pathlib import Path
from typing import Any

from . import AsrEngine, AsrRequest, AsrResult

log = logging.getLogger(__name__)

_SAMPLE_RATE = 16000

# OpenWhispr modelRegistry URLs (sherpa-onnx INT8 packs).
PARAKEET_MODELS: dict[str, dict[str, Any]] = {
    "parakeet-tdt": {
        "display_name": "Parakeet TDT 0.6B",
        "description": (
            "NVIDIA Parakeet realtime-class offline ASR via sherpa-onnx. "
            "Faster than Whisper for English/multilingual dictation."
        ),
        "size": "~650 MB",
        "tier": "speed",
        "license": "CC-BY-4.0",
        "model_url": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
            "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2"
        ),
        "extract_dir": "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
        "runtime": "offline",
        "languages": [{"code": "en", "label": "English"}, {"code": "", "label": "Auto"}],
    },
    "nemotron-streaming": {
        "display_name": "Nemotron Streaming EN",
        "description": (
            "NVIDIA Nemotron speech streaming (560ms chunks) via sherpa-onnx. "
            "Best for live dictation partials."
        ),
        "size": "~600 MB",
        "tier": "streaming",
        "license": "CC-BY-4.0",
        "model_url": (
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
            "sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25.tar.bz2"
        ),
        "extract_dir": (
            "sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25"
        ),
        "runtime": "online",
        "languages": [{"code": "en", "label": "English"}],
    },
}


def parakeet_models_root() -> Path:
    from ...config import get_settings

    settings = get_settings()
    root = Path(settings.models_dir) / "parakeet-models"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _model_dir(name: str) -> Path:
    spec = PARAKEET_MODELS[name]
    return parakeet_models_root() / str(spec["extract_dir"])


def _required_files(model_dir: Path) -> list[Path]:
    return [
        model_dir / "encoder.int8.onnx",
        model_dir / "decoder.int8.onnx",
        model_dir / "joiner.int8.onnx",
        model_dir / "tokens.txt",
    ]


def model_downloaded(name: str) -> bool:
    if name not in PARAKEET_MODELS:
        return False
    d = _model_dir(name)
    return all(p.is_file() for p in _required_files(d))


def download_model(name: str, progress_cb=None) -> Path:
    """Download + extract a Parakeet/Nemotron pack. Returns model dir."""
    if name not in PARAKEET_MODELS:
        raise KeyError(name)
    if model_downloaded(name):
        return _model_dir(name)

    spec = PARAKEET_MODELS[name]
    url = str(spec["model_url"])
    root = parakeet_models_root()
    root.mkdir(parents=True, exist_ok=True)
    archive = root / f"{name}.tar.bz2"
    if progress_cb:
        progress_cb(f"Downloading {name}…")
    log.info("Downloading Parakeet model %s from %s", name, url)

    def _report(block_num: int, block_size: int, total: int) -> None:
        if progress_cb and total > 0:
            done = min(total, block_num * block_size)
            progress_cb(f"{name}: {done / 1048576:.0f}/{total / 1048576:.0f} MB")

    urllib.request.urlretrieve(url, archive, reporthook=_report)
    if progress_cb:
        progress_cb(f"Extracting {name}…")
    with tarfile.open(archive, "r:bz2") as tf:
        tf.extractall(root)
    try:
        archive.unlink(missing_ok=True)
    except OSError:
        pass
    d = _model_dir(name)
    if not model_downloaded(name):
        raise FileNotFoundError(f"Parakeet extract incomplete: {d}")
    return d


class ParakeetEngine(AsrEngine):
    """sherpa-onnx Parakeet (offline) or Nemotron (online streaming)."""

    def __init__(
        self,
        name: str,
        *,
        device_request: str = "auto",
    ) -> None:
        if name not in PARAKEET_MODELS:
            raise KeyError(name)
        spec = PARAKEET_MODELS[name]
        self.name = name
        self.display_name = str(spec["display_name"])
        self.description = str(spec["description"])
        self.license = str(spec.get("license") or "")
        self.model_url = str(spec.get("model_url") or "")
        self._size_label = str(spec.get("size") or "")
        self._tier = str(spec.get("tier") or "")
        self._runtime = str(spec.get("runtime") or "offline")
        self._langs = list(spec.get("languages") or [])
        self._device_request = device_request
        self._recognizer: Any = None

    def sample_rate(self) -> int:
        return _SAMPLE_RATE

    def languages(self) -> list[dict[str, str]]:
        return list(self._langs)

    def downloaded(self) -> bool:
        return model_downloaded(self.name)

    def is_loaded(self) -> bool:
        return self._recognizer is not None

    def _provider(self) -> str:
        req = (self._device_request or "auto").lower()
        if req == "cpu":
            return "cpu"
        try:
            import torch

            if torch.cuda.is_available():
                return "cuda"
        except Exception:  # noqa: BLE001
            pass
        return "cpu"

    def load(self) -> None:
        if self.is_loaded():
            return
        try:
            import sherpa_onnx
        except ImportError as exc:
            raise RuntimeError(
                "sherpa-onnx is not installed. Run: pip install sherpa-onnx"
            ) from exc
        if not self.downloaded():
            download_model(self.name)
        d = _model_dir(self.name)
        provider = self._provider()
        if self._runtime == "online":
            self._recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
                tokens=str(d / "tokens.txt"),
                encoder=str(d / "encoder.int8.onnx"),
                decoder=str(d / "decoder.int8.onnx"),
                joiner=str(d / "joiner.int8.onnx"),
                num_threads=2,
                sample_rate=_SAMPLE_RATE,
                feature_dim=80,
                provider=provider,
            )
        else:
            self._recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
                tokens=str(d / "tokens.txt"),
                encoder=str(d / "encoder.int8.onnx"),
                decoder=str(d / "decoder.int8.onnx"),
                joiner=str(d / "joiner.int8.onnx"),
                num_threads=2,
                sample_rate=_SAMPLE_RATE,
                feature_dim=80,
                provider=provider,
            )
        log.info("Parakeet %s loaded (provider=%s)", self.name, provider)

    def unload(self) -> None:
        self._recognizer = None

    def _load_wav(self, path: str):
        import librosa

        return librosa.load(path, sr=_SAMPLE_RATE, mono=True)[0]

    def transcribe(self, req: AsrRequest) -> AsrResult:
        if not self.is_loaded():
            self.load()
        import numpy as np

        wav = np.asarray(self._load_wav(req.audio_path), dtype=np.float32)
        duration = len(wav) / float(_SAMPLE_RATE)
        if req.dictate:
            from .silero_vad import has_speech

            if req.silero_vad and not has_speech(wav):
                return AsrResult(
                    text="",
                    language=(req.language or "en").strip().lower() or "en",
                    duration_sec=duration,
                    inference_ms=0,
                    segments=[],
                )

        t0 = time.perf_counter()
        if self._runtime == "online":
            text = self._online_decode(wav)
        else:
            text = self._offline_decode(wav)
        inference_ms = int((time.perf_counter() - t0) * 1000)
        lang = (req.language or "en").strip().lower() or "en"
        return AsrResult(
            text=(text or "").strip(),
            language=lang,
            duration_sec=duration,
            inference_ms=inference_ms,
            segments=[],
            confidence=None,
            low_confidence=False,
        )

    def _offline_decode(self, wav) -> str:
        stream = self._recognizer.create_stream()
        stream.accept_waveform(_SAMPLE_RATE, wav)
        self._recognizer.decode_stream(stream)
        return self._recognizer.get_result(stream)

    def _online_decode(self, wav) -> str:
        stream = self._recognizer.create_stream()
        # Feed ~500ms chunks (OpenWhispr ONLINE_CHUNK).
        chunk = 8000
        for i in range(0, len(wav), chunk):
            stream.accept_waveform(_SAMPLE_RATE, wav[i : i + chunk])
            while self._recognizer.is_ready(stream):
                self._recognizer.decode_stream(stream)
        # End-tail padding ~0.6s silence (Nemotron 560ms design).
        import numpy as np

        pad = np.zeros(int(_SAMPLE_RATE * 0.6), dtype=np.float32)
        stream.accept_waveform(_SAMPLE_RATE, pad)
        stream.input_finished()
        while self._recognizer.is_ready(stream):
            self._recognizer.decode_stream(stream)
        return self._recognizer.get_result(stream)

    def transcribe_stream(self, req: AsrRequest):
        """Yield progressive text for online models; offline → single result."""
        if self._runtime != "online":
            yield self.transcribe(req)
            return
        if not self.is_loaded():
            self.load()
        import numpy as np

        wav = np.asarray(self._load_wav(req.audio_path), dtype=np.float32)
        duration = len(wav) / float(_SAMPLE_RATE)
        if req.dictate:
            from .silero_vad import has_speech

            if req.silero_vad and not has_speech(wav):
                yield AsrResult(
                    text="",
                    language=(req.language or "en").strip().lower() or "en",
                    duration_sec=duration,
                    inference_ms=0,
                    segments=[],
                )
                return

        t0 = time.perf_counter()
        stream = self._recognizer.create_stream()
        chunk = 8000
        last = ""
        lang = (req.language or "en").strip().lower() or "en"
        for i in range(0, len(wav), chunk):
            stream.accept_waveform(_SAMPLE_RATE, wav[i : i + chunk])
            while self._recognizer.is_ready(stream):
                self._recognizer.decode_stream(stream)
            text = (self._recognizer.get_result(stream) or "").strip()
            if text and text != last:
                last = text
                yield AsrResult(
                    text=text,
                    language=lang,
                    duration_sec=duration,
                    inference_ms=int((time.perf_counter() - t0) * 1000),
                    segments=[],
                )
        pad = np.zeros(int(_SAMPLE_RATE * 0.6), dtype=np.float32)
        stream.accept_waveform(_SAMPLE_RATE, pad)
        stream.input_finished()
        while self._recognizer.is_ready(stream):
            self._recognizer.decode_stream(stream)
        text = (self._recognizer.get_result(stream) or "").strip()
        yield AsrResult(
            text=text,
            language=lang,
            duration_sec=duration,
            inference_ms=int((time.perf_counter() - t0) * 1000),
            segments=[],
        )

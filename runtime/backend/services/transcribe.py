"""AsrService: engine-agnostic speech-to-text orchestration.

Everything that is NOT the model lives here: format/size/duration validation,
decoding audio/video down to 16 kHz mono, the result cache, and serialization
onto the shared `GpuGate` so a transcription never runs concurrently with a
TTS synthesis.
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import logging
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from ..core.asr import AsrRequest
from ..core.exceptions import BackendError, TranscriptionCancelled
from .media_audio import (
    ALLOWED_EXT,
    VIDEO_EXT,
    is_video_ext,
    load_mono_16k,
    probe_duration_sec,
)

if TYPE_CHECKING:  # pragma: no cover
    from ..core.asr import AsrEngine
    from ..core.asr.engine_manager import AsrEngineManager
    from ..core.gpu_gate import GpuGate
    from .asr_cache import AsrCache

log = logging.getLogger(__name__)

_SAMPLE_RATE = 16000


@dataclass
class TranscribeResult:
    text: str
    language: str
    duration_sec: float
    inference_ms: int
    cache_hash: str
    cache_hit: bool = False
    segments: list[dict[str, Any]] = field(default_factory=list)
    diarized: bool = False
    confidence: float | None = None
    low_confidence: bool = False
    language_confidence: float | None = None


class AsrService:
    def __init__(
        self,
        engine: "AsrEngine | None" = None,
        gate: "GpuGate" = None,  # type: ignore[assignment]
        cache: "AsrCache | None" = None,
        max_upload_mb: int = 10240,
        max_duration_sec: int = 3600,
        timeout_s: int | None = None,
        manager: "AsrEngineManager | None" = None,
    ) -> None:
        if manager is None and engine is None:
            raise ValueError("AsrService requires manager= or engine=")
        self._manager = manager
        self._engine_fallback = engine
        self._gate = gate
        self._cache = cache
        self._max_upload_bytes = int(max_upload_mb) * 1024 * 1024
        self._max_duration_sec = float(max_duration_sec)
        self._timeout_s = timeout_s
        self._cancel = threading.Event()
        self._cancel_lock = threading.Lock()
        self._active_jobs = 0

    @property
    def engine(self) -> "AsrEngine":
        if self._manager is not None:
            return self._manager.active_engine
        assert self._engine_fallback is not None
        return self._engine_fallback

    @property
    def manager(self) -> "AsrEngineManager | None":
        return self._manager

    def request_cancel(self) -> dict:
        """Signal the current transcription (if any) to abort when possible."""
        with self._cancel_lock:
            if self._active_jobs <= 0:
                return {"state": "idle", "cancelled": False}
            self._cancel.set()
            return {"state": "cancelling", "cancelled": True}

    def _begin_job(self) -> None:
        with self._cancel_lock:
            self._active_jobs += 1
            self._cancel.clear()

    def _end_job(self) -> None:
        with self._cancel_lock:
            self._active_jobs = max(0, self._active_jobs - 1)
            if self._active_jobs == 0:
                self._cancel.clear()

    def _raise_if_cancelled(self) -> None:
        if self._cancel.is_set():
            raise TranscriptionCancelled("Transcription cancelled")

    def status(self) -> dict[str, Any]:
        e = self.engine
        engines = self._manager.info() if self._manager is not None else []
        active_row = next((x for x in engines if x.get("active")), None)
        downloaded = (
            bool(active_row.get("downloaded"))
            if active_row is not None
            else e.downloaded()
        )
        partial = bool(active_row.get("partial")) if active_row is not None else False
        base = {
            "name": e.name,
            "model_id": getattr(e, "_model_id", e.name),
            "display_name": e.display_name,
            "description": e.description,
            "license": e.license,
            "model_url": e.model_url,
            "loaded": e.is_loaded(),
            "downloaded": downloaded,
            "partial": partial,
            "languages": e.languages(),
            "max_upload_mb": self._max_upload_bytes // (1024 * 1024),
            "max_duration_sec": int(self._max_duration_sec),
            "supported_formats": sorted(ALLOWED_EXT),
            "video_formats": sorted(VIDEO_EXT),
            "active": e.name,
            "size": getattr(e, "size_label", "") or "",
            "tier": getattr(e, "tier", "") or "",
        }
        try:
            from ..core.asr.diarize import SPEAKER_EMBED_MODEL_ID, speaker_embed_downloaded

            base["diarization"] = {
                "available": True,
                "downloaded": speaker_embed_downloaded(),
                "model_id": SPEAKER_EMBED_MODEL_ID,
                "download_key": "speaker-embed",
            }
        except Exception:  # noqa: BLE001
            base["diarization"] = {
                "available": False,
                "downloaded": False,
                "model_id": "",
                "download_key": "speaker-embed",
            }
        if engines:
            base["engines"] = engines
        return base

    # -- internals
    @staticmethod
    def _stream_file_digest(path: Path) -> bytes:
        """SHA-256 of file contents without loading the whole file into RAM."""
        h = hashlib.sha256()
        with path.open("rb") as f:
            while True:
                chunk = f.read(1024 * 1024)
                if not chunk:
                    break
                h.update(chunk)
        return h.digest()

    def _cache_key(
        self,
        path: Path,
        language: str | None,
        timestamps: bool,
        *,
        diarize: bool = False,
        min_speakers: int | None = None,
        max_speakers: int | None = None,
    ) -> str:
        lang = (language or "auto").strip().lower() or "auto"
        h = hashlib.sha256()
        h.update(self._stream_file_digest(path))
        diar = int(bool(diarize))
        mn = "" if min_speakers is None else str(int(min_speakers))
        mx = "" if max_speakers is None else str(int(max_speakers))
        h.update(
            f"|{self.engine.name}|{lang}|{int(bool(timestamps))}|d{diar}|{mn}|{mx}".encode()
        )
        return "asr-" + h.hexdigest()[:24]

    @staticmethod
    def _segment_dicts(segments: list) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for s in segments:
            row: dict[str, Any] = {
                "start": s.start,
                "end": s.end,
                "text": s.text,
            }
            if getattr(s, "speaker", None):
                row["speaker"] = s.speaker
            out.append(row)
        return out

    def activate(self, name: str) -> dict[str, Any]:
        """Switch the active ASR model. Blocked while a job is running."""
        if self._manager is None:
            raise BackendError(
                "ASR model switching is unavailable",
                code="asr_unavailable",
                http_status=503,
            )
        with self._cancel_lock:
            if self._active_jobs > 0:
                raise BackendError(
                    "cannot switch speech-to-text model while transcription is running",
                    code="asr_busy",
                    http_status=409,
                )
        from ..core.asr.engine_manager import AsrEngineNotFound

        try:
            self._manager.activate(name)
        except AsrEngineNotFound as exc:
            raise BackendError(
                f"unknown ASR model: {name}",
                code="asr_not_found",
                http_status=404,
            ) from exc
        return self.status()

    def ensure_loaded(self) -> dict[str, Any]:
        """Load active ASR weights into VRAM/RAM (idempotent)."""
        if self._manager is not None:
            self._manager.ensure_active_loaded()
        elif not self.engine.is_loaded():
            if not self.engine.downloaded():
                raise BackendError(
                    "speech-to-text weights are not downloaded",
                    code="asr_unavailable",
                    http_status=503,
                )
            self.engine.load()
        return self.status()

    # -- public
    def dictate_file(
        self,
        path: str,
        language: str | None = None,
        prompt: str | None = None,
        *,
        denoise: bool = False,
        silero_vad: bool = True,
        language_hints: list[str] | None = None,
    ) -> TranscribeResult:
        """Fast path for global dictation: short clips, no result cache, anti-hallucination."""
        self._begin_job()
        try:
            # Cap dictation clips at 30s even if global ASR limit is higher.
            prev = self._max_duration_sec
            self._max_duration_sec = min(prev, 30.0)
            try:
                return self._transcribe_file_body(
                    path,
                    language=language,
                    timestamps=False,
                    use_cache=False,
                    dictate=True,
                    prompt=prompt,
                    denoise=denoise,
                    silero_vad=silero_vad,
                    language_hints=language_hints,
                )
            finally:
                self._max_duration_sec = prev
        finally:
            self._end_job()

    def dictate_stream_file(
        self,
        path: str,
        language: str | None = None,
        prompt: str | None = None,
        *,
        denoise: bool = False,
        silero_vad: bool = True,
    ):
        """Yield progressive dictate results (SSE / live overlay)."""
        self._begin_job()
        try:
            prev = self._max_duration_sec
            self._max_duration_sec = min(prev, 30.0)
            try:
                yield from self._dictate_stream_body(
                    path,
                    language=language,
                    prompt=prompt,
                    denoise=denoise,
                    silero_vad=silero_vad,
                )
            finally:
                self._max_duration_sec = prev
        finally:
            self._end_job()

    def _dictate_stream_body(
        self,
        path: str,
        language: str | None = None,
        prompt: str | None = None,
        *,
        denoise: bool = False,
        silero_vad: bool = True,
    ):
        p = Path(path)
        ext = p.suffix.lower()
        if ext not in ALLOWED_EXT:
            raise BackendError(
                f"unsupported media format '{ext}'",
                code="audio_invalid",
                http_status=400,
            )
        if not self.engine.downloaded():
            raise BackendError(
                "speech-to-text weights are not downloaded",
                code="asr_unavailable",
                http_status=503,
            )
        self._raise_if_cancelled()
        wav = load_mono_16k(p, cancel_check=self._raise_if_cancelled)
        if denoise or silero_vad:
            from .audio_frontend import prepare_dictate_wav

            wav = prepare_dictate_wav(
                wav, sample_rate=_SAMPLE_RATE, denoise=denoise, silero_trim=silero_vad
            )
        duration = len(wav) / float(_SAMPLE_RATE) if len(wav) else 0.0
        if len(wav) < int(_SAMPLE_RATE * 0.15):
            yield TranscribeResult(
                text="",
                language=(language or "").strip().lower() or "",
                duration_sec=duration,
                inference_ms=0,
                cache_hash="",
                cache_hit=False,
                segments=[],
                diarized=False,
            )
            return
        if duration > self._max_duration_sec:
            raise BackendError(
                f"media is {duration:.0f}s; limit is {self._max_duration_sec:.0f}s",
                code="audio_invalid",
                http_status=400,
            )
        if not self.engine.is_loaded():
            self._raise_if_cancelled()
            try:
                self.engine.load()
            except BackendError:
                raise
            except Exception as exc:  # noqa: BLE001
                raise BackendError(
                    f"failed to load speech model: {exc}",
                    code="asr_unavailable",
                    http_status=503,
                ) from exc

        import soundfile as sf

        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            tmp_path = tmp.name
        try:
            sf.write(tmp_path, wav, _SAMPLE_RATE)
            req = AsrRequest(
                audio_path=tmp_path,
                language=language,
                timestamps=False,
                dictate=True,
                denoise=denoise,
                silero_vad=silero_vad,
                prompt=prompt,
            )
            with self._gate.exclusive():
                for res in self.engine.transcribe_stream(req):
                    self._raise_if_cancelled()
                    segments = [
                        {"start": s.start, "end": s.end, "text": s.text}
                        for s in res.segments
                    ]
                    yield TranscribeResult(
                        text=res.text,
                        language=res.language,
                        duration_sec=res.duration_sec,
                        inference_ms=res.inference_ms,
                        cache_hash="",
                        cache_hit=False,
                        segments=segments,
                        diarized=False,
                        confidence=getattr(res, "confidence", None),
                        low_confidence=bool(getattr(res, "low_confidence", False)),
                    )
        finally:
            try:
                Path(tmp_path).unlink(missing_ok=True)
            except OSError:
                pass

    def transcribe_file(
        self,
        path: str,
        language: str | None = None,
        timestamps: bool = False,
        *,
        diarize: bool = False,
        min_speakers: int | None = None,
        max_speakers: int | None = None,
    ) -> TranscribeResult:
        self._begin_job()
        try:
            return self._transcribe_file_body(
                path,
                language=language,
                timestamps=timestamps,
                use_cache=True,
                diarize=diarize,
                min_speakers=min_speakers,
                max_speakers=max_speakers,
            )
        finally:
            self._end_job()

    def _transcribe_file_body(
        self,
        path: str,
        language: str | None = None,
        timestamps: bool = False,
        *,
        use_cache: bool = True,
        dictate: bool = False,
        prompt: str | None = None,
        diarize: bool = False,
        min_speakers: int | None = None,
        max_speakers: int | None = None,
        denoise: bool = False,
        silero_vad: bool = True,
        language_hints: list[str] | None = None,
    ) -> TranscribeResult:
        # Diarization needs timed spans; force timestamps when speakers are on.
        want_diarize = bool(diarize) and not dictate
        if want_diarize:
            timestamps = True

        p = Path(path)
        ext = p.suffix.lower()
        if ext not in ALLOWED_EXT:
            raise BackendError(
                f"unsupported media format '{ext}'; expected one of "
                + ", ".join(sorted(ALLOWED_EXT)),
                code="audio_invalid",
                http_status=400,
            )
        try:
            size = p.stat().st_size
        except OSError as exc:
            raise BackendError(
                "media file not readable",
                code="audio_invalid",
                http_status=400,
            ) from exc
        if size > self._max_upload_bytes:
            kind = "video" if is_video_ext(ext) else "audio"
            raise BackendError(
                f"{kind} is {size / 1048576:.1f} MB; limit is "
                f"{self._max_upload_bytes / 1048576:.0f} MB",
                code="audio_too_large",
                http_status=413,
            )
        if not self.engine.downloaded():
            raise BackendError(
                "speech-to-text weights are not downloaded",
                code="asr_unavailable",
                http_status=503,
            )

        self._raise_if_cancelled()

        key = self._cache_key(
            p,
            language,
            timestamps,
            diarize=want_diarize,
            min_speakers=min_speakers,
            max_speakers=max_speakers,
        )
        if use_cache and self._cache is not None and self._cache.enabled:
            hit = self._cache.get(key)
            if hit is not None:
                return TranscribeResult(
                    text=hit["text"],
                    language=hit["language"],
                    duration_sec=hit["duration_sec"],
                    inference_ms=hit["inference_ms"],
                    cache_hash=key,
                    cache_hit=True,
                    segments=hit.get("segments", []),
                    diarized=bool(hit.get("diarized", False)),
                )

        # Fail fast on overlong video when ffprobe is available.
        probed = probe_duration_sec(p)
        if probed is not None and probed > self._max_duration_sec:
            raise BackendError(
                f"media is {probed:.0f}s; limit is {self._max_duration_sec:.0f}s",
                code="audio_invalid",
                http_status=400,
            )

        self._raise_if_cancelled()
        wav = load_mono_16k(p, cancel_check=self._raise_if_cancelled)
        if dictate and (denoise or silero_vad):
            from .audio_frontend import prepare_dictate_wav

            wav = prepare_dictate_wav(
                wav,
                sample_rate=_SAMPLE_RATE,
                denoise=denoise,
                silero_trim=silero_vad,
            )
        duration = len(wav) / float(_SAMPLE_RATE) if len(wav) else 0.0
        if dictate and len(wav) < int(_SAMPLE_RATE * 0.15):
            return TranscribeResult(
                text="",
                language=(language or "").strip().lower() or "",
                duration_sec=duration,
                inference_ms=0,
                cache_hash="",
                cache_hit=False,
                segments=[],
                diarized=False,
            )
        if duration > self._max_duration_sec:
            raise BackendError(
                f"media is {duration:.0f}s; limit is {self._max_duration_sec:.0f}s",
                code="audio_invalid",
                http_status=400,
            )

        if not self.engine.is_loaded():
            self._raise_if_cancelled()
            try:
                self.engine.load()
            except BackendError:
                raise
            except Exception as exc:  # noqa: BLE001
                raise BackendError(
                    f"failed to load speech model: {exc}",
                    code="asr_unavailable",
                    http_status=503,
                ) from exc

        # Hand the engine a normalized 16 kHz mono WAV so it never has to know
        # about the caller's container format.
        import soundfile as sf

        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            tmp_path = tmp.name
        try:
            self._raise_if_cancelled()
            sf.write(tmp_path, wav, _SAMPLE_RATE)

            if want_diarize:
                # ElevenLabs-style: discover speaker turns, then Whisper each
                # slice in isolation (far more accurate than slicing one transcript).
                from ..core.asr.diarize import diarize_transcribe, format_diarized_text

                def _diarize_job():
                    return diarize_transcribe(
                        wav,
                        self.engine.transcribe,
                        language=language,
                        min_speakers=min_speakers,
                        max_speakers=max_speakers,
                        cancel_check=self._raise_if_cancelled,
                    )

                t0 = time.perf_counter()
                try:
                    segs = self._gate.run(_diarize_job, timeout=self._timeout_s)
                except concurrent.futures.TimeoutError as exc:
                    raise BackendError(
                        "speaker diarization timed out",
                        code="asr_timeout",
                        http_status=504,
                    ) from exc
                inference_ms = int((time.perf_counter() - t0) * 1000)
                diarized = any(getattr(s, "speaker", None) for s in segs)
                text = format_diarized_text(segs) if diarized else " ".join(
                    (s.text or "").strip() for s in segs
                )
                # Language: prefer caller override, else default en for diarize path.
                lang_out = (language or "").strip().lower() or "en"
                duration_sec = len(wav) / float(_SAMPLE_RATE)
                res = SimpleNamespace(
                    text=text,
                    language=lang_out,
                    duration_sec=duration_sec,
                    inference_ms=inference_ms,
                    segments=segs,
                )
            else:
                req = AsrRequest(
                    audio_path=tmp_path,
                    language=language,
                    timestamps=timestamps,
                    dictate=dictate,
                    prompt=prompt,
                    diarize=False,
                    min_speakers=min_speakers,
                    max_speakers=max_speakers,
                    denoise=denoise,
                    silero_vad=silero_vad,
                    language_hints=language_hints,
                )
                try:
                    res = self._gate.run(
                        self.engine.transcribe, req, timeout=self._timeout_s
                    )
                except concurrent.futures.TimeoutError as exc:
                    raise BackendError(
                        "transcription timed out",
                        code="asr_timeout",
                        http_status=504,
                    ) from exc
                diarized = False
                text = res.text
                segs = list(res.segments)
        finally:
            try:
                Path(tmp_path).unlink(missing_ok=True)
            except OSError:
                pass

        # Drop late GPU output when the client cancelled mid-run.
        self._raise_if_cancelled()

        segments = self._segment_dicts(segs)
        payload = {
            "text": text,
            "language": res.language,
            "duration_sec": res.duration_sec,
            "inference_ms": res.inference_ms,
            "segments": segments,
            "diarized": diarized,
        }
        if use_cache and self._cache is not None and self._cache.enabled:
            self._cache.put(key, payload)

        return TranscribeResult(
            text=text,
            language=res.language,
            duration_sec=res.duration_sec,
            inference_ms=res.inference_ms,
            cache_hash=key,
            cache_hit=False,
            segments=segments,
            diarized=diarized,
            confidence=getattr(res, "confidence", None),
            low_confidence=bool(getattr(res, "low_confidence", False)),
            language_confidence=getattr(res, "language_confidence", None),
        )

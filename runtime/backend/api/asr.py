"""POST /api/asr/transcribe + GET /api/asr/status + model switch.

Weight downloads deliberately have no route here: `api/engines.py`'s
`/{name}/download` validates against `DOWNLOADABLE` rather than the TTS
engine registry, so `/api/engines/whisper-turbo/download` (and siblings)
drive the shared ModelDownloader — same UX as TTS weight jobs.
"""

from __future__ import annotations

import json
import logging
import shutil
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from ..core.exceptions import TranscriptionCancelled
from ..services.dictate_cleanup import cleanup_with_ollama
from ..services.synth_cache import SynthCache
from .deps import get_asr_service, get_synth_cache
from .schemas import (
    AsrActivateBody,
    AsrEnginesListResponse,
    AsrStatusResponse,
    AsrTranscribeResponse,
)

log = logging.getLogger(__name__)
router = APIRouter(tags=["asr"])


class AsrCancelResponse(BaseModel):
    state: str
    cancelled: bool


class DictateCleanupBody(BaseModel):
    transcript: str
    language: str | None = None
    app: str | None = None
    title: str | None = None
    tone: str | None = None
    known_words: list[str] | None = None
    ollama_url: str = "http://127.0.0.1:11434"
    model: str = "qwen2.5:3b"


class DictateCleanupResponse(BaseModel):
    text: str
    used_llm: bool
    model: str | None = None
    error: str | None = None


@router.get("/api/asr/status", response_model=AsrStatusResponse)
def asr_status(svc=Depends(get_asr_service)) -> AsrStatusResponse:
    return AsrStatusResponse(**svc.status())


@router.get("/api/asr/engines", response_model=AsrEnginesListResponse)
def list_asr_engines(svc=Depends(get_asr_service)) -> AsrEnginesListResponse:
    st = svc.status()
    return AsrEnginesListResponse(
        active=st.get("active") or st.get("name") or "",
        engines=st.get("engines") or [],
    )


@router.post("/api/asr/activate", response_model=AsrStatusResponse)
def activate_asr(body: AsrActivateBody, svc=Depends(get_asr_service)) -> AsrStatusResponse:
    return AsrStatusResponse(**svc.activate(body.name))


@router.post("/api/asr/warmup", response_model=AsrStatusResponse)
def warmup_asr(svc=Depends(get_asr_service)) -> AsrStatusResponse:
    """Load the active Whisper model so the first dictation isn't cold."""
    return AsrStatusResponse(**svc.ensure_loaded())


@router.post("/api/asr/transcribe/cancel", response_model=AsrCancelResponse)
def cancel_transcribe(svc=Depends(get_asr_service)) -> AsrCancelResponse:
    """Cancel the in-flight transcription if one is running."""
    return AsrCancelResponse(**svc.request_cancel())


@router.post("/api/asr/dictate/cleanup", response_model=DictateCleanupResponse)
def dictate_cleanup(body: DictateCleanupBody) -> DictateCleanupResponse:
    """Optional LLM polish for sealed dictation utterances (Ollama)."""
    result = cleanup_with_ollama(
        body.transcript,
        ollama_url=body.ollama_url,
        model=body.model,
        known_words=body.known_words,
        app=body.app,
        title=body.title,
        language=body.language,
        tone=body.tone,
    )
    return DictateCleanupResponse(
        text=result.get("text") or "",
        used_llm=bool(result.get("used_llm")),
        model=result.get("model"),
        error=result.get("error"),
    )


def _form_bool(value: str | bool | None, default: bool) -> bool:
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in {"1", "true", "yes", "on"}


def _parse_lang_hints(raw: str | None) -> list[str] | None:
    if not raw or not str(raw).strip():
        return None
    out = [
        p.strip().lower()
        for p in str(raw).replace(";", ",").split(",")
        if p.strip()
    ]
    return out or None


@router.post("/api/asr/dictate", response_model=AsrTranscribeResponse)
def dictate(
    file: UploadFile = File(...),
    language: str | None = Form(None),
    prompt: str | None = Form(None),
    denoise: str | None = Form(None),
    silero_vad: str | None = Form(None),
    language_hints: str | None = Form(None),
    svc=Depends(get_asr_service),
) -> AsrTranscribeResponse:
    """Short-clip dictation for global voice typing (no timestamps / cache)."""
    suffix = Path(file.filename or "clip.wav").suffix or ".wav"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp_path = tmp.name
        shutil.copyfileobj(file.file, tmp)
    try:
        result = svc.dictate_file(
            tmp_path,
            language=language,
            prompt=prompt,
            denoise=_form_bool(denoise, False),
            silero_vad=_form_bool(silero_vad, True),
            language_hints=_parse_lang_hints(language_hints),
        )
    except Exception:
        log.exception(
            "dictate failed lang=%r prompt_len=%s denoise=%s silero=%s",
            language,
            len(prompt or ""),
            denoise,
            silero_vad,
        )
        raise
    finally:
        try:
            Path(tmp_path).unlink(missing_ok=True)
        except OSError:
            pass
    return AsrTranscribeResponse(**result.__dict__)


@router.post("/api/asr/dictate/stream")
def dictate_stream(
    file: UploadFile = File(...),
    language: str | None = Form(None),
    prompt: str | None = Form(None),
    denoise: str | None = Form(None),
    silero_vad: str | None = Form(None),
    svc=Depends(get_asr_service),
) -> StreamingResponse:
    """SSE token/prefix partials for live dictation overlay."""
    suffix = Path(file.filename or "clip.wav").suffix or ".wav"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp_path = tmp.name
        shutil.copyfileobj(file.file, tmp)
    want_denoise = _form_bool(denoise, False)
    want_silero = _form_bool(silero_vad, True)

    def event_gen():
        try:
            for result in svc.dictate_stream_file(
                tmp_path,
                language=language,
                prompt=prompt,
                denoise=want_denoise,
                silero_vad=want_silero,
            ):
                payload = {
                    "text": result.text,
                    "language": result.language,
                    "inference_ms": result.inference_ms,
                    "confidence": result.confidence,
                    "low_confidence": result.low_confidence,
                }
                yield f"data: {json.dumps(payload)}\n\n"
            yield "data: [DONE]\n\n"
        except TranscriptionCancelled:
            yield f"data: {json.dumps({'error': 'cancelled'})}\n\n"
        except Exception as exc:  # noqa: BLE001
            log.exception("dictate stream failed")
            yield f"data: {json.dumps({'error': str(exc)})}\n\n"
        finally:
            try:
                Path(tmp_path).unlink(missing_ok=True)
            except OSError:
                pass

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.post(
    "/api/asr/transcribe",
    response_model=AsrTranscribeResponse,
    response_model_exclude_none=True,
)
def transcribe(
    file: UploadFile | None = File(None),
    cache_hash: str | None = Form(None),
    language: str | None = Form(None),
    timestamps: bool = Form(False),
    diarize: bool = Form(False),
    min_speakers: int | None = Form(None),
    max_speakers: int | None = Form(None),
    svc=Depends(get_asr_service),
    cache: SynthCache = Depends(get_synth_cache),
) -> AsrTranscribeResponse:
    """Transcribe an uploaded file, or audio already in the synthesis cache.

    Exactly one of `file` / `cache_hash` must be provided. The `cache_hash`
    form is how subtitles are produced for generated audio without a re-upload.

    When ``diarize`` is true, timed segments are labeled ``Speaker N`` (forces
    timestamps). Optional ``min_speakers`` / ``max_speakers`` bound clustering.
    """
    has_file = file is not None and bool(file.filename)
    has_hash = bool(cache_hash)
    if has_file == has_hash:
        raise HTTPException(
            status_code=422,
            detail="provide exactly one of 'file' or 'cache_hash'",
        )

    if min_speakers is not None and min_speakers < 1:
        raise HTTPException(status_code=422, detail="min_speakers must be >= 1")
    if max_speakers is not None and max_speakers < 1:
        raise HTTPException(status_code=422, detail="max_speakers must be >= 1")
    if (
        min_speakers is not None
        and max_speakers is not None
        and min_speakers > max_speakers
    ):
        raise HTTPException(
            status_code=422, detail="min_speakers cannot exceed max_speakers"
        )

    try:
        if has_hash:
            entry = cache.get(cache_hash)  # type: ignore[arg-type]
            if entry is None or not entry.wav_path.is_file():
                raise HTTPException(status_code=404, detail=f"clip not found: {cache_hash}")
            result = svc.transcribe_file(
                str(entry.wav_path),
                language=language,
                timestamps=timestamps,
                diarize=diarize,
                min_speakers=min_speakers,
                max_speakers=max_speakers,
            )
            return AsrTranscribeResponse(**result.__dict__)

        # Uploaded file: persist to a temp path with its original suffix so the
        # service's extension check and librosa's decoder both see the real format.
        suffix = Path(file.filename or "").suffix  # type: ignore[union-attr]
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp_path = tmp.name
            shutil.copyfileobj(file.file, tmp)  # type: ignore[union-attr]
        try:
            result = svc.transcribe_file(
                tmp_path,
                language=language,
                timestamps=timestamps,
                diarize=diarize,
                min_speakers=min_speakers,
                max_speakers=max_speakers,
            )
        finally:
            try:
                Path(tmp_path).unlink(missing_ok=True)
            except OSError:
                pass

        return AsrTranscribeResponse(**result.__dict__)
    except TranscriptionCancelled:
        raise

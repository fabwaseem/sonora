"""Voice management endpoints."""

from __future__ import annotations

import io
import zipfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from ..core.exceptions import BuiltInVoiceProtected, VoiceInvalid, VoiceNotFound
from ..services.voices import VoiceInfo, VoiceRegistry
from .deps import get_asr_service, get_voice_registry
from .schemas import (
    UploadVoiceResponse,
    VoiceInfoModel,
    VoiceListResponse,
    VoiceMetaUpdate,
    VoiceTranscribeBody,
    VoiceTranscribeResponse,
)

router = APIRouter(prefix="/api/voices", tags=["voices"])


def _voice_model(v: VoiceInfo) -> VoiceInfoModel:
    return VoiceInfoModel(
        id=v.id,
        name=v.name,
        gender=v.gender,
        language=v.language,
        source=v.source,
        size_bytes=v.size_bytes,
        duration_sec=v.duration_sec,
        sample_rate=v.sample_rate,
        engine=v.engine,
        reference_transcript=v.reference_transcript,
        has_avatar=v.has_avatar,
    )


@router.get("", response_model=VoiceListResponse)
def list_voices(reg: VoiceRegistry = Depends(get_voice_registry)) -> VoiceListResponse:
    return VoiceListResponse(voices=[_voice_model(v) for v in reg.list()])


@router.get("/export")
def export_voices_zip(reg: VoiceRegistry = Depends(get_voice_registry)) -> StreamingResponse:
    """Zip every filesystem clone reference (built-in library + user uploads)."""
    files = reg.list_file_voices()
    if not files:
        raise HTTPException(status_code=404, detail="no voice samples to export")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        used: set[str] = set()
        for info, path in files:
            name = path.name
            if name in used:
                name = f"{info.id}{path.suffix}"
            used.add(name)
            if info.source == "upload":
                folder = "uploads"
            elif info.engine in {"kokoro", "qwen"}:
                folder = f"engines/{info.engine}"
            else:
                folder = "library"
            zf.write(path, arcname=f"{folder}/{name}")
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={
            "Content-Disposition": 'attachment; filename="sonora-voices.zip"'
        },
    )


@router.post(
    "/upload",
    response_model=UploadVoiceResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_voice(
    file: UploadFile = File(...),
    name: str | None = Form(default=None, description="Display name (e.g. 'Amelia')"),
    gender: str | None = Form(
        default=None, description="'man', 'woman', or 'nonbinary'"
    ),
    language: str | None = Form(default=None, description="Language tag, e.g. 'en'"),
    avatar: UploadFile | None = File(
        default=None, description="Optional square portrait (jpg/png/webp)"
    ),
    reg: VoiceRegistry = Depends(get_voice_registry),
) -> UploadVoiceResponse:
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="empty file")

    avatar_bytes: bytes | None = None
    if avatar is not None and avatar.filename:
        avatar_bytes = await avatar.read()
        if not avatar_bytes:
            avatar_bytes = None

    try:
        info = reg.save_upload(
            raw,
            file.filename or "voice.wav",
            name=name,
            gender=gender,
            language=language,
            avatar_bytes=avatar_bytes,
        )
    except VoiceInvalid as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return UploadVoiceResponse(
        id=info.id,
        name=info.name,
        size_bytes=info.size_bytes or 0,
        duration_sec=info.duration_sec or 0.0,
        sample_rate=info.sample_rate or 0,
    )


@router.get("/{voice_id}/audio")
def download_voice_audio(
    voice_id: str,
    reg: VoiceRegistry = Depends(get_voice_registry),
) -> FileResponse:
    try:
        path: Path = reg.get(voice_id)
    except VoiceNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return FileResponse(
        path,
        filename=path.name,
        media_type="application/octet-stream",
    )


@router.get("/{voice_id}/avatar")
def download_voice_avatar(
    voice_id: str,
    reg: VoiceRegistry = Depends(get_voice_registry),
) -> FileResponse:
    try:
        path = reg.get_avatar(voice_id)
    except VoiceNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    media = {
        ".png": "image/png",
        ".webp": "image/webp",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
    }.get(path.suffix.lower(), "application/octet-stream")
    return FileResponse(
        path,
        filename=path.name,
        media_type=media,
        # User-uploaded portraits change often — avoid sticky browser cache.
        headers={"Cache-Control": "private, max-age=0, must-revalidate"},
    )


@router.post("/{voice_id}/avatar", response_model=VoiceInfoModel)
async def upload_voice_avatar(
    voice_id: str,
    file: UploadFile = File(...),
    reg: VoiceRegistry = Depends(get_voice_registry),
) -> VoiceInfoModel:
    """Replace the portrait for a custom (uploaded) voice."""
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="empty avatar file")
    try:
        info = reg.save_avatar(voice_id, raw)
    except BuiltInVoiceProtected as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except VoiceNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except VoiceInvalid as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _voice_model(info)


@router.delete("/{voice_id}/avatar", response_model=VoiceInfoModel)
def clear_voice_avatar(
    voice_id: str,
    reg: VoiceRegistry = Depends(get_voice_registry),
) -> VoiceInfoModel:
    """Remove a custom voice's portrait (falls back to gradient in UI)."""
    try:
        info = reg.clear_avatar(voice_id)
    except BuiltInVoiceProtected as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except VoiceNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return _voice_model(info)


@router.post("/{voice_id}/meta", response_model=VoiceInfoModel)
def update_voice_meta(
    voice_id: str,
    body: VoiceMetaUpdate,
    reg: VoiceRegistry = Depends(get_voice_registry),
) -> VoiceInfoModel:
    """Update name / gender / language for an existing voice (built-in or upload)."""
    try:
        info = reg.update_meta(
            voice_id,
            name=body.name,
            gender=body.gender,
            language=body.language,
            reference_transcript=body.reference_transcript,
        )
    except BuiltInVoiceProtected as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except VoiceNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return _voice_model(info)


@router.post("/{voice_id}/transcribe", response_model=VoiceTranscribeResponse)
def transcribe_voice(
    voice_id: str,
    body: VoiceTranscribeBody | None = None,
    reg: VoiceRegistry = Depends(get_voice_registry),
    asr=Depends(get_asr_service),
) -> VoiceTranscribeResponse:
    """Transcribe a stored reference voice, for VoxCPM's `reference_transcript`.

    Returns the text; it is deliberately NOT persisted here. The user reviews it
    in the voice-meta dialog and saves via POST /api/voices/{id}/meta.
    """
    path = reg.get(voice_id)  # raises VoiceNotFound -> 404
    result = asr.transcribe_file(
        str(path), language=(body.language if body else None), timestamps=False
    )
    return VoiceTranscribeResponse(text=result.text, language=result.language)


@router.delete("/{voice_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_voice(
    voice_id: str, reg: VoiceRegistry = Depends(get_voice_registry)
) -> JSONResponse:
    try:
        reg.delete(voice_id)
    except BuiltInVoiceProtected as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except VoiceNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return JSONResponse(status_code=204, content=None)

"""Optimize and persist square voice avatar JPEGs."""

from __future__ import annotations

import io
from pathlib import Path

from ..core.exceptions import VoiceInvalid

AVATAR_OUT_PX = 256
AVATAR_JPEG_QUALITY = 82
AVATAR_MAX_BYTES = 8 * 1024 * 1024  # 8 MB upload cap
ALLOWED_AVATAR_TYPES = {
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
}
ALLOWED_AVATAR_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp", ".gif"}


def optimize_avatar_image(raw: bytes) -> bytes:
    """Decode any common image and return a 256×256 progressive JPEG."""
    if not raw:
        raise VoiceInvalid("empty avatar image")
    if len(raw) > AVATAR_MAX_BYTES:
        raise VoiceInvalid(
            f"avatar too large ({len(raw)} bytes); max {AVATAR_MAX_BYTES // (1024 * 1024)} MB"
        )
    try:
        from PIL import Image, ImageOps
    except ImportError as exc:  # pragma: no cover
        raise VoiceInvalid(
            "Pillow is required for avatar uploads — re-run desktop setup / pip install Pillow"
        ) from exc

    try:
        with Image.open(io.BytesIO(raw)) as im:
            im = ImageOps.exif_transpose(im)
            im = im.convert("RGB")
            # Center-crop to square, then downscale
            w, h = im.size
            side = min(w, h)
            left = (w - side) // 2
            top = (h - side) // 2
            im = im.crop((left, top, left + side, top + side))
            if side != AVATAR_OUT_PX:
                im = im.resize((AVATAR_OUT_PX, AVATAR_OUT_PX), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            im.save(
                out,
                format="JPEG",
                quality=AVATAR_JPEG_QUALITY,
                optimize=True,
                progressive=True,
            )
            return out.getvalue()
    except VoiceInvalid:
        raise
    except Exception as exc:  # noqa: BLE001
        raise VoiceInvalid(f"could not decode avatar image: {exc}") from exc


def avatar_dest(avatars_dir: Path, voice_id: str) -> Path:
    return Path(avatars_dir) / "upload" / f"{voice_id}.jpg"


def write_upload_avatar(avatars_dir: Path, voice_id: str, raw: bytes) -> Path:
    """Optimize and write ``voice_avatars/upload/<id>.jpg``. Returns path."""
    jpeg = optimize_avatar_image(raw)
    dest = avatar_dest(avatars_dir, voice_id)
    dest.parent.mkdir(parents=True, exist_ok=True)
    # Clear other extensions left from older runs
    for ext in (".png", ".webp", ".jpeg"):
        alt = dest.with_suffix(ext)
        if alt.is_file() and alt != dest:
            alt.unlink(missing_ok=True)
    dest.write_bytes(jpeg)
    return dest.resolve()


def delete_upload_avatar(avatars_dir: Path, voice_id: str) -> None:
    base = Path(avatars_dir) / "upload"
    if not base.is_dir():
        return
    for ext in (".jpg", ".jpeg", ".png", ".webp"):
        path = base / f"{voice_id}{ext}"
        if path.is_file():
            path.unlink(missing_ok=True)

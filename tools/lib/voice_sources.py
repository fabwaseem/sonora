"""Collect every Sonora voice (library + engine catalogs) into structured dicts."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND = REPO_ROOT / "runtime" / "backend"
VOICES_DIR = BACKEND / "voices"
UPLOADS_DIR = BACKEND / "uploads"
SAMPLES_DIR = BACKEND / "voice_samples"
# Ship alongside voice_samples; generation scripts live in tools/ only.
AVATARS_DIR = BACKEND / "voice_avatars"

# Keep catalogs in sync with engine modules (no import of heavy torch stacks).
_KOKORO: list[dict[str, str]] = [
    {"id": "af_heart", "name": "Heart", "gender": "woman", "language": "en-us"},
    {"id": "af_alloy", "name": "Alloy", "gender": "woman", "language": "en-us"},
    {"id": "af_aoede", "name": "Aoede", "gender": "woman", "language": "en-us"},
    {"id": "af_bella", "name": "Bella", "gender": "woman", "language": "en-us"},
    {"id": "af_jessica", "name": "Jessica", "gender": "woman", "language": "en-us"},
    {"id": "af_kore", "name": "Kore", "gender": "woman", "language": "en-us"},
    {"id": "af_nicole", "name": "Nicole", "gender": "woman", "language": "en-us"},
    {"id": "af_nova", "name": "Nova", "gender": "woman", "language": "en-us"},
    {"id": "af_river", "name": "River", "gender": "woman", "language": "en-us"},
    {"id": "af_sarah", "name": "Sarah", "gender": "woman", "language": "en-us"},
    {"id": "af_sky", "name": "Sky", "gender": "woman", "language": "en-us"},
    {"id": "am_adam", "name": "Adam", "gender": "man", "language": "en-us"},
    {"id": "am_echo", "name": "Echo", "gender": "man", "language": "en-us"},
    {"id": "am_eric", "name": "Eric", "gender": "man", "language": "en-us"},
    {"id": "am_fenrir", "name": "Fenrir", "gender": "man", "language": "en-us"},
    {"id": "am_liam", "name": "Liam", "gender": "man", "language": "en-us"},
    {"id": "am_michael", "name": "Michael", "gender": "man", "language": "en-us"},
    {"id": "am_onyx", "name": "Onyx", "gender": "man", "language": "en-us"},
    {"id": "am_puck", "name": "Puck", "gender": "man", "language": "en-us"},
    {"id": "am_santa", "name": "Santa", "gender": "man", "language": "en-us"},
    {"id": "bf_alice", "name": "Alice", "gender": "woman", "language": "en-gb"},
    {"id": "bf_emma", "name": "Emma", "gender": "woman", "language": "en-gb"},
    {"id": "bf_isabella", "name": "Isabella", "gender": "woman", "language": "en-gb"},
    {"id": "bf_lily", "name": "Lily", "gender": "woman", "language": "en-gb"},
    {"id": "bm_daniel", "name": "Daniel", "gender": "man", "language": "en-gb"},
    {"id": "bm_fable", "name": "Fable", "gender": "man", "language": "en-gb"},
    {"id": "bm_george", "name": "George", "gender": "man", "language": "en-gb"},
    {"id": "bm_lewis", "name": "Lewis", "gender": "man", "language": "en-gb"},
    {"id": "jf_alpha", "name": "Alpha", "gender": "woman", "language": "ja"},
    {"id": "jf_gongitsune", "name": "Gongitsune", "gender": "woman", "language": "ja"},
    {"id": "jf_nezumi", "name": "Nezumi", "gender": "woman", "language": "ja"},
    {"id": "jf_tebukuro", "name": "Tebukuro", "gender": "woman", "language": "ja"},
    {"id": "jm_kumo", "name": "Kumo", "gender": "man", "language": "ja"},
    {"id": "zf_xiaobei", "name": "Xiaobei", "gender": "woman", "language": "zh"},
    {"id": "zf_xiaoni", "name": "Xiaoni", "gender": "woman", "language": "zh"},
    {"id": "zf_xiaoxiao", "name": "Xiaoxiao", "gender": "woman", "language": "zh"},
    {"id": "zf_xiaoyi", "name": "Xiaoyi", "gender": "woman", "language": "zh"},
    {"id": "zm_yunjian", "name": "Yunjian", "gender": "man", "language": "zh"},
    {"id": "zm_yunxi", "name": "Yunxi", "gender": "man", "language": "zh"},
    {"id": "zm_yunxia", "name": "Yunxia", "gender": "man", "language": "zh"},
    {"id": "zm_yunyang", "name": "Yunyang", "gender": "man", "language": "zh"},
]

_QWEN: list[dict[str, str]] = [
    {"id": "Vivian", "name": "Vivian", "gender": "woman", "language": "zh",
     "extra": "bright young female"},
    {"id": "Serena", "name": "Serena", "gender": "woman", "language": "zh",
     "extra": "warm gentle female"},
    {"id": "Uncle_Fu", "name": "Uncle Fu", "gender": "man", "language": "zh",
     "extra": "seasoned mellow older male"},
    {"id": "Dylan", "name": "Dylan", "gender": "man", "language": "zh",
     "extra": "Beijing male"},
    {"id": "Eric", "name": "Eric", "gender": "man", "language": "zh",
     "extra": "Chengdu male"},
    {"id": "Ryan", "name": "Ryan", "gender": "man", "language": "en",
     "extra": "dynamic male"},
    {"id": "Aiden", "name": "Aiden", "gender": "man", "language": "en",
     "extra": "sunny American male"},
    {"id": "Ono_Anna", "name": "Ono Anna", "gender": "woman", "language": "ja",
     "extra": "playful female"},
    {"id": "Sohee", "name": "Sohee", "gender": "woman", "language": "ko",
     "extra": "warm Korean female"},
]

_AUDIO_EXTS = (".wav", ".mp3", ".flac", ".ogg", ".m4a")


def _rel(path: Path | None) -> str | None:
    if path is None:
        return None
    try:
        return path.resolve().relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return str(path)


def _sample_path(engine: str, voice_id: str) -> Path | None:
    base = SAMPLES_DIR / engine
    for ext in _AUDIO_EXTS:
        p = base / f"{voice_id}{ext}"
        if p.is_file():
            return p
    return None


def _avatar_rel(source: str, engine: str | None, voice_id: str) -> str:
    folder = engine if source == "engine_catalog" and engine else source
    return f"runtime/backend/voice_avatars/{folder}/{voice_id}.jpg"


def _entry(
    *,
    voice_id: str,
    name: str,
    source: str,
    gender: str | None,
    language: str | None,
    engine: str | None = None,
    audio_path: Path | None = None,
    extra: str | None = None,
) -> dict[str, Any]:
    key = f"{engine}:{voice_id}" if engine else f"library:{voice_id}"
    sample = _sample_path(engine, voice_id) if engine else None
    folder = engine if source == "engine_catalog" and engine else source
    avatar = None
    for ext in (".jpg", ".jpeg", ".png", ".webp"):
        candidate = AVATARS_DIR / folder / f"{voice_id}{ext}"
        if candidate.is_file():
            avatar = candidate
            break
    return {
        "key": key,
        "id": voice_id,
        "name": name,
        "source": source,
        "engine": engine,
        "gender": gender,
        "language": language,
        "extra": extra,
        "audio_path": _rel(audio_path),
        "sample_wav": _rel(sample),
        "avatar_path": _rel(avatar) if avatar else _avatar_rel(source, engine, voice_id),
        "avatar_exists": avatar is not None,
        "sample_exists": bool(sample and sample.is_file()),
    }


def _load_voices_json() -> dict[str, dict[str, Any]]:
    path = VOICES_DIR / "voices.json"
    if not path.is_file():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    return data if isinstance(data, dict) else {}


def collect_library_voices() -> list[dict[str, Any]]:
    meta = _load_voices_json()
    out: list[dict[str, Any]] = []
    if not VOICES_DIR.is_dir():
        return out
    for path in sorted(VOICES_DIR.iterdir()):
        if not path.is_file() or path.suffix.lower() not in _AUDIO_EXTS:
            continue
        stem = path.stem
        m = meta.get(stem, {})
        name = m.get("name") or stem.split("_", 1)[-1]
        out.append(
            _entry(
                voice_id=stem,
                name=str(name),
                source="library",
                gender=m.get("gender"),
                language=m.get("language") or "en",
                audio_path=path,
            )
        )
    return out


def collect_upload_voices() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if not UPLOADS_DIR.is_dir():
        return out
    meta_path = UPLOADS_DIR / "voices.json"
    meta: dict[str, Any] = {}
    if meta_path.is_file():
        raw = json.loads(meta_path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            meta = raw
    for path in sorted(UPLOADS_DIR.iterdir()):
        if not path.is_file() or path.suffix.lower() not in _AUDIO_EXTS:
            continue
        stem = path.stem
        m = meta.get(stem, {}) if isinstance(meta.get(stem), dict) else {}
        out.append(
            _entry(
                voice_id=stem,
                name=str(m.get("name") or stem),
                source="upload",
                gender=m.get("gender"),
                language=m.get("language"),
                audio_path=path,
            )
        )
    return out


def collect_engine_voices() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for v in _KOKORO:
        out.append(
            _entry(
                voice_id=v["id"],
                name=v["name"],
                source="engine_catalog",
                gender=v["gender"],
                language=v["language"],
                engine="kokoro",
            )
        )
    for v in _QWEN:
        out.append(
            _entry(
                voice_id=v["id"],
                name=v["name"],
                source="engine_catalog",
                gender=v["gender"],
                language=v["language"],
                engine="qwen",
                extra=v.get("extra"),
            )
        )
    return out


def build_catalog() -> dict[str, Any]:
    voices = collect_library_voices() + collect_engine_voices() + collect_upload_voices()
    by_source: dict[str, int] = {}
    for v in voices:
        by_source[v["source"]] = by_source.get(v["source"], 0) + 1
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "repo": str(REPO_ROOT),
        "counts": {
            "total": len(voices),
            "by_source": by_source,
            "with_sample": sum(1 for v in voices if v["sample_exists"]),
            "with_avatar": sum(1 for v in voices if v["avatar_exists"]),
        },
        "theme": {
            "bg": "#000000",
            "surface": "#121214",
            "accent": "#3b82f6",
            "font": "Manrope",
        },
        "voices": voices,
    }

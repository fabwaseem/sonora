#!/usr/bin/env python3
"""Generate Sonora-themed voice avatars with OpenAI GPT Image 2.

Dev utility — not part of the app bundle. Saves compact JPEGs under
``runtime/backend/voice_avatars/`` (default 256×256, quality ~82).

API generation is the slow part (~30–120s/image). Defaults favor speed:
``quality=medium`` + post-resize to avatar size. Use ``--quality high`` only
when iterating on look.

Examples::

    python gen_voice_avatars.py --only af_heart
    python gen_voice_avatars.py --skip-existing
    python gen_voice_avatars.py --reencode-only   # shrink existing PNG/JPG in place
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import os
import sys
import time
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
REPO = TOOLS.parent
sys.path.insert(0, str(TOOLS))

from lib.sonora_theme import build_avatar_prompt  # noqa: E402
from lib.voice_sources import AVATARS_DIR, build_catalog  # noqa: E402

CATALOG_PATH = TOOLS / "data" / "voices_catalog.json"
DEFAULT_MODEL = "gpt-image-2"
# API still needs a decent canvas; we downscale locally afterward.
DEFAULT_SIZE = "1024x1024"
DEFAULT_QUALITY = "medium"
# UI avatars are ~36–40px CSS (~72–80 retina). 256px is plenty of headroom.
DEFAULT_OUT_PX = 256
DEFAULT_JPEG_QUALITY = 82


def _load_dotenv() -> None:
    env_path = REPO / ".env"
    try:
        from dotenv import load_dotenv
    except ImportError:
        if env_path.is_file():
            for line in env_path.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, _, v = line.partition("=")
                os.environ.setdefault(k.strip(), v.strip().strip("'\""))
        return
    load_dotenv(env_path)


def _ensure_catalog(refresh: bool) -> dict:
    if refresh or not CATALOG_PATH.is_file():
        catalog = build_catalog()
        CATALOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        CATALOG_PATH.write_text(
            json.dumps(catalog, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        return catalog
    return json.loads(CATALOG_PATH.read_text(encoding="utf-8"))


def _save_catalog(catalog: dict) -> None:
    for v in catalog.get("voices", []):
        dest = _avatar_file(v)
        v["avatar_path"] = dest.relative_to(REPO).as_posix()
        v["avatar_exists"] = dest.is_file()
    catalog["counts"]["with_avatar"] = sum(
        1 for v in catalog.get("voices", []) if v.get("avatar_exists")
    )
    CATALOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    CATALOG_PATH.write_text(
        json.dumps(catalog, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def _avatar_file(voice: dict) -> Path:
    """Canonical on-disk path (always .jpg)."""
    engine = voice.get("engine")
    source = voice.get("source") or "library"
    folder = engine if source == "engine_catalog" and engine else source
    return AVATARS_DIR / folder / f"{voice['id']}.jpg"


def _existing_avatar(voice: dict) -> Path | None:
    """Any existing portrait for this voice (jpg preferred, then png)."""
    dest = _avatar_file(voice)
    if dest.is_file():
        return dest
    for ext in (".jpeg", ".png", ".webp"):
        alt = dest.with_suffix(ext)
        if alt.is_file():
            return alt
    return None


def _filter_voices(
    voices: list[dict],
    *,
    only: set[str] | None,
    source: str | None,
    engine: str | None,
) -> list[dict]:
    out = voices
    if only:
        out = [v for v in out if v["id"] in only or v.get("key") in only]
    if source:
        out = [v for v in out if v.get("source") == source]
    if engine:
        out = [v for v in out if v.get("engine") == engine]
    return out


def _to_avatar_jpeg(
    raw: bytes,
    dest: Path,
    *,
    out_px: int,
    jpeg_quality: int,
) -> Path:
    from PIL import Image

    dest.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(io.BytesIO(raw)) as im:
        im = im.convert("RGB")
        if out_px > 0 and (im.width != out_px or im.height != out_px):
            im = im.resize((out_px, out_px), Image.Resampling.LANCZOS)
        im.save(
            dest,
            format="JPEG",
            quality=jpeg_quality,
            optimize=True,
            progressive=True,
        )
    # Drop leftover PNG if we migrated
    png = dest.with_suffix(".png")
    if png.is_file() and png != dest:
        png.unlink(missing_ok=True)
    return dest


def _generate_one(
    client,
    voice: dict,
    *,
    model: str,
    size: str,
    quality: str,
    out_px: int,
    jpeg_quality: int,
) -> Path:
    prompt = build_avatar_prompt(
        name=voice["name"],
        voice_id=voice["id"],
        gender=voice.get("gender"),
        language=voice.get("language"),
        source=voice.get("source") or "library",
        engine=voice.get("engine"),
        extra=voice.get("extra"),
    )
    dest = _avatar_file(voice)

    result = client.images.generate(
        model=model,
        prompt=prompt,
        size=size,
        quality=quality,
        output_format="jpeg",
        n=1,
    )
    raw_b64 = result.data[0].b64_json
    if not raw_b64:
        raise RuntimeError(f"No image payload for {voice['id']}")
    raw = base64.b64decode(raw_b64)
    _to_avatar_jpeg(raw, dest, out_px=out_px, jpeg_quality=jpeg_quality)

    prompt_path = dest.with_suffix(".prompt.txt")
    prompt_path.write_text(prompt + "\n", encoding="utf-8")
    return dest


def _reencode_existing(*, out_px: int, jpeg_quality: int) -> int:
    """Resize/compress every PNG/JPG under voice_avatars/ to compact JPEG."""
    if not AVATARS_DIR.is_dir():
        print(f"No avatars dir at {AVATARS_DIR}")
        return 0
    n = 0
    for path in sorted(AVATARS_DIR.rglob("*")):
        if path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"}:
            continue
        raw = path.read_bytes()
        dest = path.with_suffix(".jpg")
        before = path.stat().st_size
        _to_avatar_jpeg(raw, dest, out_px=out_px, jpeg_quality=jpeg_quality)
        after = dest.stat().st_size
        if path != dest and path.is_file():
            path.unlink(missing_ok=True)
        print(f"  {dest.relative_to(REPO)}  {before // 1024}KB -> {after // 1024}KB")
        n += 1
    return n


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--only", default="", help="Comma-separated voice ids or keys")
    p.add_argument("--source", choices=["library", "engine_catalog", "upload"])
    p.add_argument("--engine", choices=["kokoro", "qwen"])
    p.add_argument("--limit", type=int, default=0, help="Max voices to generate (0=all)")
    p.add_argument("--skip-existing", action="store_true")
    p.add_argument("--force", action="store_true", help="Overwrite existing avatars")
    p.add_argument("--dry-run", action="store_true", help="Print prompts only")
    p.add_argument("--refresh-catalog", action="store_true")
    p.add_argument(
        "--reencode-only",
        action="store_true",
        help="Only resize/compress existing images to JPEG (no API calls).",
    )
    p.add_argument("--model", default=DEFAULT_MODEL)
    p.add_argument("--size", default=DEFAULT_SIZE, help="API generation canvas")
    p.add_argument(
        "--quality",
        default=DEFAULT_QUALITY,
        choices=["low", "medium", "high", "auto"],
        help="API quality (medium is much faster than high)",
    )
    p.add_argument(
        "--out-px",
        type=int,
        default=DEFAULT_OUT_PX,
        help=f"Final square JPEG edge length (default {DEFAULT_OUT_PX})",
    )
    p.add_argument(
        "--jpeg-quality",
        type=int,
        default=DEFAULT_JPEG_QUALITY,
        help=f"JPEG quality 1–95 (default {DEFAULT_JPEG_QUALITY})",
    )
    p.add_argument("--sleep", type=float, default=0.25, help="Pause between API calls")
    args = p.parse_args(argv)

    _load_dotenv()

    if args.reencode_only:
        n = _reencode_existing(out_px=args.out_px, jpeg_quality=args.jpeg_quality)
        catalog = _ensure_catalog(True)
        _save_catalog(catalog)
        print(f"Re-encoded {n} avatar(s).")
        return 0

    catalog = _ensure_catalog(args.refresh_catalog)
    only = {s.strip() for s in args.only.split(",") if s.strip()} or None
    selected = _filter_voices(
        catalog.get("voices", []),
        only=only,
        source=args.source,
        engine=args.engine,
    )
    if not selected:
        print("No voices matched filters.", file=sys.stderr)
        return 1

    if args.limit and args.limit > 0:
        selected = selected[: args.limit]

    print(
        f"Selected {len(selected)} voice(s). model={args.model} "
        f"api_size={args.size} api_quality={args.quality} "
        f"out={args.out_px}px jpeg_q={args.jpeg_quality}"
    )

    client = None
    if not args.dry_run:
        if not os.environ.get("OPENAI_API_KEY"):
            print("OPENAI_API_KEY missing — set it in repo-root .env", file=sys.stderr)
            return 1
        try:
            from openai import OpenAI
            from PIL import Image  # noqa: F401 — fail fast if missing
        except ImportError:
            print("Install deps: pip install -r tools/requirements.txt", file=sys.stderr)
            return 1
        client = OpenAI()

    ok = skipped = failed = 0
    for i, voice in enumerate(selected, 1):
        dest = _avatar_file(voice)
        existing = _existing_avatar(voice)
        label = voice.get("key") or voice["id"]
        if existing and args.skip_existing and not args.force:
            print(f"[{i}/{len(selected)}] skip {label} (exists)")
            skipped += 1
            continue
        if existing and not args.force and not args.skip_existing and not args.dry_run:
            print(f"[{i}/{len(selected)}] skip {label} (exists; use --force)")
            skipped += 1
            continue

        if args.dry_run:
            prompt = build_avatar_prompt(
                name=voice["name"],
                voice_id=voice["id"],
                gender=voice.get("gender"),
                language=voice.get("language"),
                source=voice.get("source") or "library",
                engine=voice.get("engine"),
                extra=voice.get("extra"),
            )
            print(f"\n===== {label} → {dest} =====\n{prompt}\n")
            ok += 1
            continue

        print(f"[{i}/{len(selected)}] generate {label} …")
        try:
            path = _generate_one(
                client,
                voice,
                model=args.model,
                size=args.size,
                quality=args.quality,
                out_px=args.out_px,
                jpeg_quality=args.jpeg_quality,
            )
            kb = path.stat().st_size // 1024
            print(f"  wrote {path.relative_to(REPO)} ({kb} KB)")
            voice["avatar_exists"] = True
            voice["avatar_path"] = path.relative_to(REPO).as_posix()
            ok += 1
        except Exception as exc:  # noqa: BLE001
            print(f"  FAILED {label}: {exc}", file=sys.stderr)
            failed += 1
        if args.sleep > 0 and i < len(selected):
            time.sleep(args.sleep)

    if not args.dry_run:
        _save_catalog(catalog)

    print(f"Done. generated={ok} skipped={skipped} failed={failed}")
    return 0 if failed == 0 else 2


if __name__ == "__main__":
    raise SystemExit(main())

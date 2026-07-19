"""Fetch CC0 LibriVox reference clips (via OwenTyme/voice-zero) into voices/.

Samples are already noise-reduced and trimmed (~7–12 s) for zero-shot TTS.
We re-encode to 24 kHz mono MP3 to match the existing built-in format.

  python -m backend.scripts.fetch_builtin_voices

Requires: ffmpeg on PATH, network access.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

VOICES_DIR = Path(__file__).resolve().parent.parent / "voices"
RAW_BASE = "https://raw.githubusercontent.com/OwenTyme/voice-zero/main/voices"

# Curated subset: clear solo speech, mixed gender / accent. Source files are
# CC0 (LibriVox / Archive.org) — see voices/ATTRIBUTION.md.
CATALOG: list[dict[str, str]] = [
    # —— women ——
    {
        "id": "en_Linda",
        "src": "linda_johnson.flac",
        "name": "Linda",
        "gender": "woman",
        "language": "en",
        "accent": "American",
        "reader": "Linda Johnson",
    },
    {
        "id": "en_Janelle",
        "src": "a_janelle_risa.flac",
        "name": "Janelle",
        "gender": "woman",
        "language": "en",
        "accent": "American",
        "reader": "A. Janelle Risa",
    },
    {
        "id": "en_Cori",
        "src": "cori_samuel.flac",
        "name": "Cori",
        "gender": "woman",
        "language": "en",
        "accent": "English (UK)",
        "reader": "Cori Samuel",
    },
    {
        "id": "en_Annie",
        "src": "annie_coleman_rothenberg.flac",
        "name": "Annie",
        "gender": "woman",
        "language": "en",
        "accent": "American",
        "reader": "Annie Coleman Rothenberg",
    },
    {
        "id": "en_Amy",
        "src": "amy_koenig.flac",
        "name": "Amy",
        "gender": "woman",
        "language": "en",
        "accent": "American",
        "reader": "Amy Koenig",
    },
    {
        "id": "en_Jodi",
        "src": "jodi_krangle.flac",
        "name": "Jodi",
        "gender": "woman",
        "language": "en",
        "accent": "American",
        "reader": "Jodi Krangle",
    },
    {
        "id": "en_Kristen",
        "src": "kristen_mcquillin.flac",
        "name": "Kristen",
        "gender": "woman",
        "language": "en",
        "accent": "American",
        "reader": "Kristen McQuillin",
    },
    {
        "id": "en_Karen",
        "src": "karen_savage.flac",
        "name": "Karen",
        "gender": "woman",
        "language": "en",
        "accent": "American",
        "reader": "Karen Savage",
    },
    {
        "id": "en_Emily",
        "src": "emily_anderson.flac",
        "name": "Emily",
        "gender": "woman",
        "language": "en",
        "accent": "American",
        "reader": "Emily Anderson",
    },
    {
        "id": "en_Christine",
        "src": "christine_blachford.flac",
        "name": "Christine",
        "gender": "woman",
        "language": "en",
        "accent": "English (UK)",
        "reader": "Christine Blachford",
    },
    {
        "id": "en_Annise",
        "src": "annise.flac",
        "name": "Annise",
        "gender": "woman",
        "language": "en",
        "accent": "Australian",
        "reader": "Annise",
    },
    {
        "id": "en_Lucy",
        "src": "lucy_burgoyne.flac",
        "name": "Lucy",
        "gender": "woman",
        "language": "en",
        "accent": "English (UK)",
        "reader": "Lucy Burgoyne",
    },
    {
        "id": "en_Maria",
        "src": "maria_kasper.flac",
        "name": "Maria",
        "gender": "woman",
        "language": "en",
        "accent": "American",
        "reader": "Maria Kasper",
    },
    {
        "id": "en_Ruth",
        "src": "ruth_golding.flac",
        "name": "Ruth",
        "gender": "woman",
        "language": "en",
        "accent": "English (UK)",
        "reader": "Ruth Golding",
    },
    # —— men ——
    {
        "id": "en_Phil",
        "src": "phil_chenevert.flac",
        "name": "Phil",
        "gender": "man",
        "language": "en",
        "accent": "American",
        "reader": "Phil Chenevert",
    },
    {
        "id": "en_Alan",
        "src": "alan_davis_drake.flac",
        "name": "Alan",
        "gender": "man",
        "language": "en",
        "accent": "American (NYC)",
        "reader": "Alan Davis Drake",
    },
    {
        "id": "en_Mark",
        "src": "mark_nelson.flac",
        "name": "Mark",
        "gender": "man",
        "language": "en",
        "accent": "American",
        "reader": "Mark Nelson",
    },
    {
        "id": "en_David",
        "src": "david_wales.flac",
        "name": "David",
        "gender": "man",
        "language": "en",
        "accent": "American",
        "reader": "David Wales",
    },
    {
        "id": "en_George",
        "src": "george_fairchild.flac",
        "name": "George",
        "gender": "man",
        "language": "en",
        "accent": "American",
        "reader": "George Fairchild",
    },
    {
        "id": "en_Clark",
        "src": "david_clark.flac",
        "name": "Clark",
        "gender": "man",
        "language": "en",
        "accent": "English (UK)",
        "reader": "David Clark",
    },
    {
        "id": "en_Ian",
        "src": "ian_skillen.flac",
        "name": "Ian",
        "gender": "man",
        "language": "en",
        "accent": "Scottish",
        "reader": "Ian Skillen",
    },
    {
        "id": "en_Graeme",
        "src": "graeme_dunlop.flac",
        "name": "Graeme",
        "gender": "man",
        "language": "en",
        "accent": "Australian",
        "reader": "Graeme Dunlop",
    },
    {
        "id": "en_Jason",
        "src": "jason_mayoff.flac",
        "name": "Jason",
        "gender": "man",
        "language": "en",
        "accent": "American",
        "reader": "Jason Mayoff",
    },
    {
        "id": "en_Donald",
        "src": "donald_malone.flac",
        "name": "Donald",
        "gender": "man",
        "language": "en",
        "accent": "American (Midwest)",
        "reader": "Donald Malone",
    },
    {
        "id": "en_Simon",
        "src": "simon_evers.flac",
        "name": "Simon",
        "gender": "man",
        "language": "en",
        "accent": "English (UK)",
        "reader": "Simon Evers",
    },
    {
        "id": "en_Peter",
        "src": "peter_yearsley.flac",
        "name": "Peter",
        "gender": "man",
        "language": "en",
        "accent": "English (UK)",
        "reader": "Peter Yearsley",
    },
    {
        "id": "en_Robert",
        "src": "robert_garrison.flac",
        "name": "Robert",
        "gender": "man",
        "language": "en",
        "accent": "American",
        "reader": "Robert Garrison",
    },
    {
        "id": "en_Steve",
        "src": "steve_lawrence.flac",
        "name": "Steve",
        "gender": "man",
        "language": "en",
        "accent": "American",
        "reader": "Steve Lawrence",
    },
]


def _download(url: str, dest: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "voice-studio/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp, dest.open("wb") as out:
        out.write(resp.read())


def _to_mp3(src: Path, dest: Path) -> None:
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(src),
        "-ac",
        "1",
        "-ar",
        "24000",
        "-codec:a",
        "libmp3lame",
        "-q:a",
        "2",
        str(dest),
    ]
    subprocess.run(cmd, check=True, capture_output=True)


def main() -> int:
    VOICES_DIR.mkdir(parents=True, exist_ok=True)
    # Drop Hamza if present.
    for stale in ("ur_Hamza.mp3", "ur_Hamza.wav", "ur_Hamza.flac"):
        p = VOICES_DIR / stale
        if p.is_file():
            p.unlink()
            print(f"removed {p.name}")

    meta: dict[str, dict] = {}
    # Preserve Amelia / Mike if still on disk.
    existing_meta_path = VOICES_DIR / "voices.json"
    if existing_meta_path.is_file():
        try:
            prev = json.loads(existing_meta_path.read_text(encoding="utf-8"))
            for keep in ("en_Amelia", "en_Mike"):
                if keep in prev and (VOICES_DIR / f"{keep}.mp3").is_file():
                    meta[keep] = prev[keep]
        except Exception:
            pass

    ok = 0
    with tempfile.TemporaryDirectory(prefix="vs-voices-") as tmp:
        tmp_dir = Path(tmp)
        for entry in CATALOG:
            out = VOICES_DIR / f"{entry['id']}.mp3"
            url = f"{RAW_BASE}/{entry['src']}"
            print(f"  {entry['id']}: fetching {entry['src']}…")
            try:
                raw = tmp_dir / entry["src"]
                _download(url, raw)
                _to_mp3(raw, out)
            except Exception as exc:  # noqa: BLE001
                print(f"  {entry['id']}: FAILED — {exc}", file=sys.stderr)
                continue
            meta[entry["id"]] = {
                "name": entry["name"],
                "gender": entry["gender"],
                "language": entry["language"],
            }
            size = out.stat().st_size
            print(f"  {entry['id']}: wrote {out.name} ({size:,} bytes)")
            ok += 1

    existing_meta_path.write_text(
        json.dumps(meta, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(f"\nDone: {ok}/{len(CATALOG)} new voices. Meta -> {existing_meta_path}")
    return 0 if ok == len(CATALOG) else 1


if __name__ == "__main__":
    raise SystemExit(main())

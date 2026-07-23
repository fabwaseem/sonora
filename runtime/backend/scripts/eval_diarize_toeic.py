"""Compare Sonora diarization to the ElevenLabs TOEIC reference export."""

from __future__ import annotations

import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO.parent))

from backend.core.hf_paths import configure_hf_cache  # noqa: E402
from backend.config import BACKEND_ROOT  # noqa: E402

configure_hf_cache(BACKEND_ROOT / "models")

import librosa  # noqa: E402
from backend.core.asr.diarize import (  # noqa: E402
    diarize_transcribe,
    discover_turns,
    format_diarized_text,
)
from backend.core.asr.whisper_engine import WhisperEngine  # noqa: E402

REF_PATH = Path(
    r"c:\Users\fabwa\Downloads\TOEIC_Listening_Part_3-_Conversations_-_Exercise_2_eng.txt"
)
AUDIO = r"c:\Users\fabwa\Downloads\Music\TOEIC Listening Part 3- Conversations - Exercise 2.mp3"


def parse_ref(text: str) -> list[tuple[int, str]]:
    blocks: list[tuple[int, str]] = []
    for m in re.finditer(
        r"(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3}) "
        r"\[Speaker (\d+)\]\s*\n(.*?)(?=\n\n|\Z)",
        text,
        re.S,
    ):
        blocks.append((int(m.group(3)), " ".join(m.group(4).split())))
    return blocks


def soft_eq(a: str, b: str) -> bool:
    """Whitespace-normalized equality; trailing period optional (export style)."""
    return " ".join(a.split()).rstrip(". ") == " ".join(b.split()).rstrip(". ")


def main() -> int:
    ref = parse_ref(REF_PATH.read_text(encoding="utf-8"))
    wav, _ = librosa.load(AUDIO, sr=16000, mono=True)
    eng = WhisperEngine(
        model_id="openai/whisper-large-v3",
        name="whisper-large-v3",
        display_name="L",
    )
    eng.load()
    turns = discover_turns(wav, min_speakers=1, max_speakers=4)
    print("turns", [(round(t.start, 2), round(t.end, 2), t.speaker) for t in turns])
    segs = diarize_transcribe(
        wav, eng.transcribe, language="en", min_speakers=1, max_speakers=4
    )
    print("segs", len(segs), "ref", len(ref))
    print(format_diarized_text(segs))
    print("====")
    ok_all = len(segs) == len(ref)
    for i, (rsp, rtx) in enumerate(ref):
        if i >= len(segs):
            print(f"MISSING cue {i}")
            ok_all = False
            continue
        osp = int(segs[i].speaker.split()[-1])
        otx = segs[i].text
        text_ok = soft_eq(rtx, otx)
        sp_ok = osp == rsp
        mark = "OK" if (text_ok and sp_ok) else "DIFF"
        print(f"[{i}] {mark} sp {rsp}->{osp}")
        if not text_ok or not sp_ok:
            print("  REF:", repr(rtx))
            print("  OUR:", repr(otx))
            ok_all = False
    print("EXACT" if ok_all else "NOT_YET")
    return 0 if ok_all else 1


if __name__ == "__main__":
    raise SystemExit(main())

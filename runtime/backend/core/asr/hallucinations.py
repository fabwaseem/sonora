"""Post-filter for Whisper non-speech hallucinations.

Whisper was trained heavily on YouTube captions and often invents phrases like
"thank you" / "thanks for watching" on silence or noise. See:

* https://github.com/huggingface/transformers/issues/24512
* arXiv:2501.11378 (Bag of Hallucinations)
* https://huggingface.co/datasets/sachaarbonel/whisper-hallucinations

Strategy: normalize, deloop, then drop whole-utterance matches against a
multilingual BoH. Soft phrases like bare "thank you" are only dropped when
the clip looks like low speech energy (caller passes speech_ratio).
"""

from __future__ import annotations

import re
import unicodedata

# Always drop when the *entire* transcript matches (YouTube / subtitle junk).
_HARD: frozenset[str] = frozenset(
    {
        # English
        "thanks for watching",
        "thank you for watching",
        "thanks for listening",
        "thank you for listening",
        "please subscribe",
        "like and subscribe",
        "subscribe",
        "subtitles by the amara org community",
        "subtitles by the amara.org community",
        "subtitles by amara.org community",
        "subtitle by the amara.org community",
        "translated by",
        "transcription by",
        "we'll be right back",
        "we will be right back",
        "see you next time",
        "see you in the next video",
        "thanks for watching please subscribe",
        "mbc news",
        "www.youtube.com",
        "youtube.com",
        # Japanese
        "ご視聴ありがとうございました",
        "ご視聴頂きありがとうございます",
        "チャンネル登録お願いします",
        # Korean
        "구독과 좋아요 부탁드려요",
        "시청해 주셔서 감사합니다",
        # Chinese
        "谢谢观看",
        "感謝收看",
        "感谢观看",
        "請不吝點贊訂閱轉發打賞支持明鏡與點點欄目",
        "字幕由amara.org社区提供",
        # Spanish / Portuguese / French / German / Italian / Russian / Arabic / Hindi / Urdu
        "gracias por ver",
        "gracias por ver el video",
        "obrigado por assistir",
        "merci d'avoir regardé",
        "merci d avoir regarde",
        "danke fürs zuschauen",
        "danke fur das zuschauen",
        "grazie per aver guardato",
        "спасибо за просмотр",
        "شكرا للمشاهدة",
        "देखने के लिए धन्यवाद",
        "دیکھنے کے لیے شکریہ",
        "thanks for watching.",
        "thank you for watching.",
    }
)

# Common silence fillers — drop only when speech_ratio is low.
_SOFT: frozenset[str] = frozenset(
    {
        "thank you",
        "thanks",
        "thank you.",
        "thanks.",
        "you",
        "you.",
        "bye",
        "bye.",
        "goodbye",
        "okay",
        "ok",
        "oh",
        "uh",
        "um",
        "hmm",
        "ah",
        "so",
        "the",
        "i'm sorry",
        "im sorry",
        "i m sorry",
        "oh my god",
        "ありがとう",
        "ありがとうございます",
        "감사합니다",
        "谢谢",
        "謝謝",
        "شكرا",
        "धन्यवाद",
        "شکریہ",
        "gracias",
        "merci",
        "danke",
        "grazie",
        "спасибо",
    }
)

_PUNCT_RE = re.compile(r"[^\w\s]+", re.UNICODE)
_SPACE_RE = re.compile(r"\s+")


def normalize_phrase(text: str) -> str:
    t = unicodedata.normalize("NFKC", text or "").strip().lower()
    t = t.replace("'", "'").replace("'", "'")
    t = _PUNCT_RE.sub(" ", t)
    t = _SPACE_RE.sub(" ", t).strip()
    return t


def deloop_text(text: str, *, min_words: int = 3, max_repeats: int = 2) -> str:
    """Collapse Whisper looping: 'A A A A' → 'A' for phrases of >= min_words."""
    words = (text or "").split()
    if len(words) < min_words * 2:
        return text
    for n in range(min(12, len(words) // 2), min_words - 1, -1):
        phrase = words[:n]
        i = 0
        while i + n <= len(words) and words[i : i + n] == phrase:
            i += n
        repeats = i // n
        if repeats >= max_repeats and i >= len(words) * 0.6:
            rest = words[i:]
            return " ".join(phrase + rest)
    return text


def scrub_hallucinations(
    text: str,
    *,
    speech_ratio: float = 1.0,
    soft_speech_ratio: float = 0.28,
) -> str:
    """Return cleaned transcript, or '' if it should be discarded."""
    raw = (text or "").strip()
    if not raw:
        return ""
    raw = deloop_text(raw)
    norm = normalize_phrase(raw)
    if not norm:
        return ""
    if norm in _HARD:
        return ""
    if speech_ratio < soft_speech_ratio and norm in _SOFT:
        return ""
    # Trailing YouTube outros glued onto real speech.
    for phrase in sorted(_HARD, key=len, reverse=True):
        if len(phrase) < 10:
            continue
        if norm.endswith(" " + phrase) or norm.endswith(phrase):
            cut = len(raw)
            # Best-effort: strip trailing match case-insensitively.
            lower = raw.lower()
            idx = lower.rfind(phrase.split()[0])
            if idx > 8:
                candidate = normalize_phrase(raw[idx:])
                if candidate == phrase or candidate.startswith(phrase):
                    raw = raw[:idx].rstrip(" .,;:!?…")
                    break
    return raw.strip()

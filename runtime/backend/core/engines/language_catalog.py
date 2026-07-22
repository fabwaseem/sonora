"""Shared ISO language catalogs for multilingual TTS engines.

UI codes are BCP-47 primary tags (``en``, ``zh``, …). Engines that need a
different wire format (e.g. Qwen's English names) map at synthesize time.
"""

from __future__ import annotations

import re
from typing import Iterable

# Display labels for ISO-639-1 / common tags used across engines.
LANGUAGE_LABELS: dict[str, str] = {
    "af": "Afrikaans",
    "am": "Amharic",
    "ar": "Arabic",
    "az": "Azerbaijani",
    "be": "Belarusian",
    "bg": "Bulgarian",
    "bn": "Bengali",
    "bs": "Bosnian",
    "ca": "Catalan",
    "cs": "Czech",
    "cy": "Welsh",
    "da": "Danish",
    "de": "German",
    "el": "Greek",
    "en": "English",
    "es": "Spanish",
    "et": "Estonian",
    "eu": "Basque",
    "fa": "Persian",
    "fi": "Finnish",
    "fil": "Filipino",
    "fr": "French",
    "ga": "Irish",
    "gl": "Galician",
    "gu": "Gujarati",
    "ha": "Hausa",
    "he": "Hebrew",
    "hi": "Hindi",
    "hr": "Croatian",
    "hu": "Hungarian",
    "hy": "Armenian",
    "id": "Indonesian",
    "is": "Icelandic",
    "it": "Italian",
    "ja": "Japanese",
    "jv": "Javanese",
    "ka": "Georgian",
    "kk": "Kazakh",
    "km": "Khmer",
    "kn": "Kannada",
    "ko": "Korean",
    "ku": "Kurdish",
    "ky": "Kyrgyz",
    "lo": "Lao",
    "lt": "Lithuanian",
    "lv": "Latvian",
    "mk": "Macedonian",
    "ml": "Malayalam",
    "mn": "Mongolian",
    "mr": "Marathi",
    "ms": "Malay",
    "my": "Burmese",
    "ne": "Nepali",
    "nl": "Dutch",
    "no": "Norwegian",
    "pa": "Punjabi",
    "pl": "Polish",
    "ps": "Pashto",
    "pt": "Portuguese",
    "ro": "Romanian",
    "ru": "Russian",
    "si": "Sinhala",
    "sk": "Slovak",
    "sl": "Slovenian",
    "so": "Somali",
    "sq": "Albanian",
    "sr": "Serbian",
    "sv": "Swedish",
    "sw": "Swahili",
    "ta": "Tamil",
    "te": "Telugu",
    "th": "Thai",
    "tl": "Tagalog",
    "tr": "Turkish",
    "uk": "Ukrainian",
    "ur": "Urdu",
    "uz": "Uzbek",
    "vi": "Vietnamese",
    "yo": "Yoruba",
    "zh": "Chinese",
    "zu": "Zulu",
    # Kokoro voice groups (voice filter only — not Models focus list).
    "en-us": "English (US)",
    "en-gb": "English (UK)",
}

# Chatterbox Multilingual V3 (23).
CHATTERBOX_LANGUAGE_IDS: tuple[str, ...] = (
    "ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi",
    "it", "ja", "ko", "ms", "nl", "no", "pl", "pt", "ru", "sv",
    "sw", "tr", "zh",
)

# VoxCPM2 official 30-language set (ISO tags).
VOXCPM_LANGUAGE_IDS: tuple[str, ...] = (
    "ar", "my", "zh", "da", "nl", "en", "fi", "fr", "de", "el",
    "he", "hi", "id", "it", "ja", "km", "ko", "lo", "ms", "no",
    "pl", "pt", "ru", "es", "sw", "sv", "tl", "th", "tr", "vi",
)

# Qwen3-TTS CustomVoice — ISO codes; mapped to English names for the worker.
QWEN_LANGUAGE_IDS: tuple[str, ...] = (
    "zh",
    "en",
    "ja",
    "ko",
    "de",
    "fr",
    "ru",
    "pt",
    "es",
    "it",
)

QWEN_ISO_TO_NAME: dict[str, str] = {
    "auto": "Auto",
    "zh": "Chinese",
    "en": "English",
    "ja": "Japanese",
    "ko": "Korean",
    "de": "German",
    "fr": "French",
    "ru": "Russian",
    "pt": "Portuguese",
    "es": "Spanish",
    "it": "Italian",
}

QWEN_NAME_TO_ISO: dict[str, str] = {
    v.lower(): k for k, v in QWEN_ISO_TO_NAME.items()
}

# Coqui XTTS languages (Urdu-FT checkpoint — native `ur` + multilingual set).
# UI uses "zh"; engine maps to wire format "zh-cn" at synthesize time.
XTTS_LANGUAGE_IDS: tuple[str, ...] = (
    "en", "es", "fr", "de", "it", "pt", "pl", "tr", "ru", "nl",
    "cs", "ar", "zh", "ja", "hu", "ko", "hi", "ur",
)

# OmniVoice covers 600+ languages. Per-engine picker lists this common set;
# leave Speech language on Auto for anything else.
OMNIVOICE_LANGUAGE_IDS: tuple[str, ...] = (
    "af", "am", "ar", "az", "be", "bg", "bn", "bs", "ca", "cs",
    "cy", "da", "de", "el", "en", "es", "et", "eu", "fa", "fi",
    "fr", "ga", "gl", "gu", "ha", "he", "hi", "hr", "hu", "hy",
    "id", "is", "it", "ja", "jv", "ka", "kk", "km", "kn", "ko",
    "ku", "ky", "lo", "lt", "lv", "mk", "ml", "mn", "mr", "ms",
    "my", "ne", "nl", "no", "pa", "pl", "ps", "pt", "ro", "ru",
    "si", "sk", "sl", "so", "sq", "sr", "sv", "sw", "ta", "te",
    "th", "tl", "tr", "uk", "ur", "uz", "vi", "yo", "zh", "zu",
)

# Models modal focus list: one entry per language (no en-us / en-gb dupes).
FOCUS_LANGUAGE_IDS: tuple[str, ...] = tuple(
    sorted(
        {
            *CHATTERBOX_LANGUAGE_IDS,
            *VOXCPM_LANGUAGE_IDS,
            *QWEN_LANGUAGE_IDS,
            *OMNIVOICE_LANGUAGE_IDS,
            *XTTS_LANGUAGE_IDS,
        }
    )
)

# Recommendation priority when a language is supported by multiple engines.
_ENGINE_PRIORITY: tuple[str, ...] = (
    "omnivoice",
    "xtts",
    "voxcpm",
    "chatterbox",
    "qwen",
    "kokoro",
    "vibevoice",
)

_ENGINE_LANG_SETS: dict[str, frozenset[str]] = {
    "chatterbox": frozenset(CHATTERBOX_LANGUAGE_IDS),
    "voxcpm": frozenset(VOXCPM_LANGUAGE_IDS),
    "qwen": frozenset(QWEN_LANGUAGE_IDS),
    "omnivoice": frozenset(OMNIVOICE_LANGUAGE_IDS),
    "xtts": frozenset(XTTS_LANGUAGE_IDS),
    "kokoro": frozenset({"en-us", "en-gb", "en", "ja", "zh"}),
    "vibevoice": frozenset(),
}


def language_label(code: str) -> str:
    c = (code or "").strip()
    if not c:
        return ""
    if c.lower() == "auto":
        return "Auto"
    return LANGUAGE_LABELS.get(c, LANGUAGE_LABELS.get(c.lower(), c))


def lang_entries(codes: Iterable[str]) -> list[dict[str, str]]:
    """UI language options as ``[{"code","label"}, ...]``."""
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for raw in codes:
        code = (raw or "").strip()
        if not code or code in seen:
            continue
        seen.add(code)
        out.append({"code": code, "label": language_label(code)})
    return out


def focus_language_entries() -> list[dict[str, str]]:
    """Deduped Models-modal language list, sorted by label."""
    return sorted(
        lang_entries(FOCUS_LANGUAGE_IDS),
        key=lambda row: row["label"].casefold(),
    )


def normalize_iso(value: str | None, *, default: str = "en") -> str:
    """Coerce free-text / BCP-47 into a primary ISO tag (or ``auto``)."""
    if not value:
        return default
    raw = value.strip()
    if not raw:
        return default
    lower = raw.lower()
    if lower in ("auto", "detect", "default"):
        return "auto"
    if lower in QWEN_NAME_TO_ISO:
        return QWEN_NAME_TO_ISO[lower]
    # Models focus uses plain ``en``; Kokoro keeps regional codes elsewhere.
    if lower in ("en-us", "en-gb", "en_us", "en_gb"):
        return "en"
    primary = lower.split("-")[0].split("_")[0]
    if primary == "fil":
        return "tl"
    if len(primary) >= 2:
        return primary[:2]
    return default


# Urdu-specific letters in the Arabic block (vs generic Arabic / Persian).
_URDU_MARK_RE = re.compile(
    r"[\u0679\u067A-\u0699\u06A9-\u06D4]"
)
_ARABIC_BLOCK_RE = re.compile(
    r"[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]"
)
_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
_CJK_RE = re.compile(
    r"[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]"
)
_HEBREW_RE = re.compile(r"[\u0590-\u05FF]")
_CYRILLIC_RE = re.compile(r"[\u0400-\u04FF]")


def infer_language_from_text(text: str | None) -> str | None:
    """Guess a speech language from script when the UI language is Auto.

    Prefers Urdu over generic Arabic when Urdu-specific letters appear —
    critical for XTTS Urdu-FT quality (must use ``language=ur``, not ``en``).
    """
    s = text or ""
    if not s.strip():
        return None
    if _ARABIC_BLOCK_RE.search(s):
        if _URDU_MARK_RE.search(s):
            return "ur"
        return "ar"
    if _HEBREW_RE.search(s):
        return "he"
    if _DEVANAGARI_RE.search(s):
        return "hi"
    if _CJK_RE.search(s):
        # Ambiguous CJK — Chinese is the common default for mixed CJK TTS.
        if re.search(r"[\u3040-\u30FF]", s):
            return "ja"
        if re.search(r"[\uAC00-\uD7AF]", s):
            return "ko"
        return "zh"
    if _CYRILLIC_RE.search(s):
        return "ru"
    return None


def qwen_wire_language(language_id: str | None) -> str:
    """Map ISO / Auto to the English name Qwen's worker expects."""
    code = normalize_iso(language_id, default="auto")
    if code == "auto":
        return "Auto"
    return QWEN_ISO_TO_NAME.get(code, "Auto")


def engine_supports_language(engine: str, language_id: str | None) -> bool:
    """True if ``engine`` is a reasonable choice for ``language_id``."""
    code = normalize_iso(language_id, default="")
    if not code or code == "auto":
        return True
    supported = _ENGINE_LANG_SETS.get(engine)
    if supported is None:
        return False
    if engine == "omnivoice":
        return True
    if engine == "vibevoice":
        return True
    if engine == "kokoro":
        if code == "en":
            return True
        return code in supported
    return code in supported


def recommend_engines_for_language(language_id: str | None) -> list[str]:
    """Ordered engine keys best suited for a speech language."""
    code = normalize_iso(language_id, default="auto")
    ranked: list[str] = []
    for name in _ENGINE_PRIORITY:
        if engine_supports_language(name, code):
            ranked.append(name)
    return ranked

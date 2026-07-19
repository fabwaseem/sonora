"""Shared Sonora visual language for avatar prompts.

Each voice gets a deterministic “character DNA” derived from its id so
avatars stay diverse across the catalog (same id → same look; different
ids → clearly different people). Vague prompts collapse to lookalike faces.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

# Matches src/index.css @theme
SONORA_COLORS = {
    "bg": "#000000",
    "surface": "#121214",
    "surface_2": "#1a1a1e",
    "border": "#2a2a2e",
    "fg": "#f4f4f5",
    "muted": "#a1a1aa",
    "accent": "#3b82f6",
    "accent_2": "#60a5fa",
}

STYLE_BIBLE = f"""
SONORA — stylized 3D voice avatar (shared look, UNIQUE face per voice)

Product: local AI voice studio. Dark booth, graphite + electric blue rim.
Style: premium modern 3D character portrait (cinematic game / polished
animation hero) — NOT photoreal, NOT a photograph, NOT anime/2D.

Shared framing (same for every voice):
- Square 1:1, head-and-shoulders, face centered for circular crop
- Solid near-black studio void, no props, no UI, no text
- Soft key light camera-left; subtle blue ({SONORA_COLORS["accent"]}) rim only
- Clean sculpted 3D materials, soft stylized skin (no pores)

Hard bans: photoreal DSLR look, purple/magenta light, logos, headphones,
mics, watermarks, busy backgrounds, lookalike generic beauty-filter faces.
""".strip()

# --- Trait banks (indexed by stable hash of voice_id) ---------------------

_AGES = (
    "early 20s",
    "mid 20s",
    "late 20s",
    "early 30s",
    "mid 30s",
    "late 30s",
    "early 40s",
    "mid 40s",
    "late 40s",
    "early 50s",
)

_FACE_SHAPES = (
    "oval face with soft cheekbones",
    "heart-shaped face with a pointed chin",
    "square jaw with a strong chin",
    "round face with full cheeks",
    "long rectangular face",
    "diamond face with high cheekbones",
    "soft triangular face",
    "angular V-shaped jawline",
)

_SKIN_TONES = (
    "fair cool-toned skin with light pink undertone",
    "light warm skin with peach undertone",
    "light olive skin",
    "medium golden-tan skin",
    "medium olive skin",
    "medium-deep warm brown skin",
    "deep rich brown skin",
    "deep cool ebony skin",
    "porcelain skin with cool undertone",
    "sun-kissed bronze skin",
)

_EYE_COLORS = (
    "warm brown eyes",
    "dark espresso eyes",
    "hazel-green eyes",
    "soft gray eyes",
    "blue-gray eyes",
    "amber eyes",
    "green eyes",
    "black-brown eyes",
)

_EYE_SHAPES = (
    "almond-shaped eyes",
    "round expressive eyes",
    "hooded eyes",
    "upturned eyes",
    "narrow focused eyes",
    "wide-set eyes",
    "deep-set eyes",
)

_NOSES = (
    "small straight nose",
    "soft rounded nose",
    "narrow aquiline nose",
    "button nose",
    "broad soft nose",
    "slightly upturned nose",
)

_MARKS = (
    "a faint beauty mark near the mouth",
    "light freckles across the nose bridge",
    "no freckles, clean complexion",
    "a small scar nick on the eyebrow (subtle, stylized)",
    "slight asymmetry in the smile",
    "a soft dimple on one cheek when smiling",
    "thicker expressive eyebrows",
    "thin elegant eyebrows",
)

_EXPRESSIONS = (
    "gentle closed-mouth smile",
    "bright open smile showing a hint of teeth",
    "calm neutral expression with soft eyes",
    "confident half-smile",
    "warm amused look",
    "thoughtful quiet gaze",
    "friendly welcoming expression",
    "poised professional look",
)

_HAIR_WOMAN = (
    "long straight black hair with a center part",
    "shoulder-length chestnut waves",
    "short pixie cut in ash brown",
    "long auburn curls",
    "sleek bob in jet black",
    "loose honey-blonde waves to the shoulders",
    "tight dark coils with volume on top",
    "silver-streaked dark hair in a low ponytail",
    "copper-red layered cut to the collarbone",
    "long platinum-blonde straight hair",
    "messy bun with dark brown wisps",
    "chin-length lavender-tinted dark hair (subtle fantasy tint)",
    "long braided black hair over one shoulder",
    "short curly afro with defined coils",
    "side-shaved undercut with long dark sweep",
    "soft pastel rose-tinted brown waves (subtle)",
)

_HAIR_MAN = (
    "short neat black fade with textured top",
    "medium wavy brown hair, slightly messy",
    "shaved head with light stubble",
    "longish dark hair tucked behind the ears",
    "blonde crew cut",
    "salt-and-pepper short hair",
    "thick black hair with a side part",
    "curly brown hair kept short on the sides",
    "man-bun with undercut",
    "silver-gray short hair",
    "auburn medium length with soft waves",
    "buzz cut with full beard",
    "slicked-back dark hair",
    "tousled dirty-blonde hair",
    "tight black coils cropped short",
    "long straight black hair to the shoulders",
)

_FACIAL_HAIR = (
    "clean-shaven",
    "light stubble",
    "short trimmed beard",
    "full neat beard",
    "mustache only",
    "goatee",
    "heavy 5-o'clock shadow",
    "clean-shaven with a strong jaw emphasis",
)

_OUTFITS = (
    "matte black crewneck knit",
    "charcoal ribbed turtleneck",
    "dark navy soft blazer over a black tee",
    "graphite hoodie with the hood down",
    "black leather-look jacket over a dark shirt",
    "deep forest-green knit (very dark, almost black in the booth)",
    "slate-gray open collar shirt",
    "black mock-neck with a thin silver chain (subtle)",
    "charcoal bomber jacket",
    "inky blue denim jacket over black knit",
)

_SILHOUETTE_CUES = (
    "slightly broader shoulders",
    "narrower elegant neck and shoulders",
    "athletic build",
    "slim build",
    "soft rounder silhouette",
    "tall-looking head proportions",
)

_VIBES = (
    "warm storyteller energy",
    "precise news-anchor composure",
    "playful late-night host vibe",
    "calm meditation-guide presence",
    "cinematic narrator gravity",
    "bright podcast-host friendliness",
    "quiet librarian intellect",
    "confident stage-performer spark",
    "gentle caregiver warmth",
    "sharp tech-founder cool",
)

_LOCALE_HERITAGE: dict[str, tuple[str, ...]] = {
    "en": (
        "ambiguous contemporary Western features",
        "Northern European features",
        "Mediterranean features",
        "mixed European features",
    ),
    "en-us": (
        "diverse contemporary American features",
        "African American features",
        "Latino American features",
        "East Asian American features",
        "South Asian American features",
        "mixed American features",
    ),
    "en-gb": (
        "contemporary British features",
        "Afro-Caribbean British features",
        "South Asian British features",
        "mixed British features",
    ),
    "ja": (
        "contemporary Japanese features",
        "soft Japanese features with gentle eyes",
        "sharp Japanese features with defined brows",
    ),
    "zh": (
        "contemporary Chinese features",
        "Northern Chinese features",
        "Southern Chinese features",
    ),
    "ko": (
        "contemporary Korean features",
        "soft Korean features",
        "sharp Korean features",
    ),
}


@dataclass(frozen=True)
class CharacterDNA:
    """Concrete, prompt-ready identity for one voice."""

    age: str
    face_shape: str
    skin: str
    eye_color: str
    eye_shape: str
    nose: str
    mark: str
    expression: str
    hair: str
    facial_hair: str | None
    outfit: str
    silhouette: str
    vibe: str
    heritage: str
    seed: str


def _digest(voice_id: str, name: str) -> bytes:
    return hashlib.sha256(f"{voice_id}::{name}".encode("utf-8")).digest()


def _pick(digest: bytes, offset: int, options: tuple[str, ...]) -> str:
    # Use 2 bytes per slot for a wide, stable index.
    idx = int.from_bytes(digest[offset : offset + 2], "big") % len(options)
    return options[idx]


def build_character_dna(
    *,
    name: str,
    voice_id: str,
    gender: str | None,
    language: str | None,
) -> CharacterDNA:
    dig = _digest(voice_id, name)
    g = (gender or "").strip().lower()
    is_man = g in {"man", "male"}
    is_woman = g in {"woman", "female"}

    lang = (language or "en").strip().lower()
    heritage_bank = (
        _LOCALE_HERITAGE.get(lang)
        or _LOCALE_HERITAGE.get(lang.split("-")[0])
        or _LOCALE_HERITAGE["en"]
    )

    hair = _pick(dig, 0, _HAIR_WOMAN if is_woman or not is_man else _HAIR_MAN)
    if not is_woman and not is_man:
        # Ambiguous: alternate banks by parity of first byte
        hair = _pick(dig, 0, _HAIR_WOMAN if dig[0] % 2 == 0 else _HAIR_MAN)

    facial_hair = None
    if is_man:
        facial_hair = _pick(dig, 2, _FACIAL_HAIR)

    return CharacterDNA(
        age=_pick(dig, 4, _AGES),
        face_shape=_pick(dig, 6, _FACE_SHAPES),
        skin=_pick(dig, 8, _SKIN_TONES),
        eye_color=_pick(dig, 10, _EYE_COLORS),
        eye_shape=_pick(dig, 12, _EYE_SHAPES),
        nose=_pick(dig, 14, _NOSES),
        mark=_pick(dig, 16, _MARKS),
        expression=_pick(dig, 18, _EXPRESSIONS),
        hair=hair,
        facial_hair=facial_hair,
        outfit=_pick(dig, 20, _OUTFITS),
        silhouette=_pick(dig, 22, _SILHOUETTE_CUES),
        vibe=_pick(dig, 24, _VIBES),
        heritage=_pick(dig, 26, heritage_bank),
        seed=dig[:6].hex(),
    )


def gender_phrase(gender: str | None) -> str:
    g = (gender or "").strip().lower()
    if g in {"woman", "female"}:
        return "adult woman"
    if g in {"man", "male"}:
        return "adult man"
    return "adult person"


def build_avatar_prompt(
    *,
    name: str,
    voice_id: str,
    gender: str | None,
    language: str | None,
    source: str,
    engine: str | None,
    extra: str | None = None,
) -> str:
    dna = build_character_dna(
        name=name, voice_id=voice_id, gender=gender, language=language
    )
    who = gender_phrase(gender)
    facial = f"- Facial hair: {dna.facial_hair}\n" if dna.facial_hair else ""
    engine_bit = f" ({engine})" if engine else ""
    source_bit = {
        "library": "library voice",
        "engine_catalog": "engine catalog speaker",
        "upload": "user voice",
    }.get(source, "voice")

    extra_line = f"\nAdditional notes: {extra.strip()}" if extra else ""

    # Put UNIQUE IDENTITY first — GPT Image weighs early concrete details.
    return f"""{STYLE_BIBLE}

UNIQUE IDENTITY (mandatory — this must read as a DIFFERENT person than other avatars)
Character name cue: "{name}" (do not render any text)
Role: {source_bit}{engine_bit}
Seed: {dna.seed}

Describe a stylized 3D portrait of a {dna.age} {who} with {dna.heritage}.
Concrete traits (all required):
- Face: {dna.face_shape}
- Skin: {dna.skin}
- Eyes: {dna.eye_shape}, {dna.eye_color}
- Nose: {dna.nose}
- Distinguishing mark: {dna.mark}
- Hair: {dna.hair}
{facial}- Expression: {dna.expression}
- Build cue: {dna.silhouette}
- Wardrobe: {dna.outfit}
- Presence / vibe: {dna.vibe}{extra_line}

ANTI-SAMENESS
Prioritize the listed traits over any default “attractive template” face.
Hair shape/color, age, skin tone, and face geometry must be obviously visible
so this avatar cannot be mistaken for a sibling of another Sonora speaker.

OUTPUT
Single square stylized 3D head-and-shoulders portrait, no border, no text.
""".strip()

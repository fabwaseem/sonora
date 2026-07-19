"""Smoke checks for per-voice character DNA diversity."""

from __future__ import annotations

import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))

from lib.sonora_theme import build_avatar_prompt, build_character_dna  # noqa: E402


def test_same_id_is_stable():
    a = build_character_dna(
        name="Heart", voice_id="af_heart", gender="woman", language="en-us"
    )
    b = build_character_dna(
        name="Heart", voice_id="af_heart", gender="woman", language="en-us"
    )
    assert a == b


def test_different_ids_differ():
    women = [
        build_character_dna(name=n, voice_id=i, gender="woman", language="en")
        for n, i in [
            ("Heart", "af_heart"),
            ("Amelia", "en_Amelia"),
            ("Bella", "af_bella"),
            ("Vivian", "Vivian"),
            ("Sky", "af_sky"),
            ("Nova", "af_nova"),
        ]
    ]
    men = [
        build_character_dna(name=n, voice_id=i, gender="man", language="en")
        for n, i in [
            ("Adam", "am_adam"),
            ("Alan", "en_Alan"),
            ("Mike", "en_Mike"),
            ("Eric", "am_eric"),
            ("George", "bm_george"),
        ]
    ]
    woman_keys = {(d.hair, d.skin, d.age, d.face_shape) for d in women}
    man_keys = {(d.hair, d.skin, d.age, d.face_shape) for d in men}
    assert len(woman_keys) >= 5
    assert len(man_keys) >= 4


def test_prompt_contains_concrete_traits():
    prompt = build_avatar_prompt(
        name="Heart",
        voice_id="af_heart",
        gender="woman",
        language="en-us",
        source="engine_catalog",
        engine="kokoro",
    )
    assert "UNIQUE IDENTITY" in prompt
    assert "ANTI-SAMENESS" in prompt
    assert "Hair:" in prompt
    assert "Skin:" in prompt

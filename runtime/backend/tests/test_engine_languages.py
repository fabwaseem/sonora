"""Per-engine language metadata for the UI language dropdown."""
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from backend.core.engines.chatterbox_engine import ChatterboxEngine  # noqa: E402
from backend.core.engines.kokoro_engine import KokoroEngine  # noqa: E402
from backend.core.engines.language_catalog import (  # noqa: E402
    recommend_engines_for_language,
    qwen_wire_language,
)
from backend.core.engines.omnivoice_engine import OmniVoiceEngine  # noqa: E402
from backend.core.engines.qwen_engine import QwenEngine  # noqa: E402
from backend.core.engines.voxcpm_engine import VoxCPMEngine  # noqa: E402


def test_chatterbox_languages_cover_supported_ids():
    eng = ChatterboxEngine(worker_python=Path("x"), worker_script=Path("y"))
    langs = eng.languages()
    codes = {l["code"] for l in langs}
    assert "en" in codes and "sw" in codes and "zh" in codes
    assert len(codes) == 23
    assert all(l["label"] for l in langs)


def test_kokoro_languages_are_its_voice_groups():
    eng = KokoroEngine()
    codes = {l["code"] for l in eng.languages()}
    assert codes == {"en-us", "en-gb", "ja", "zh"}


def test_omnivoice_exposes_common_languages():
    eng = OmniVoiceEngine(worker_python=Path("x"), worker_script=Path("y"))
    codes = {l["code"] for l in eng.languages()}
    assert "en" in codes and "ur" in codes and "zh" in codes and "pa" in codes
    assert "auto" not in codes
    assert "en-us" not in codes
    assert len(codes) >= 70


def test_focus_language_list_has_one_english():
    from backend.core.engines.language_catalog import focus_language_entries

    rows = focus_language_entries()
    labels = [r["label"] for r in rows]
    assert labels.count("English") == 1
    assert "Urdu" in labels
    assert "English (US)" not in labels
    assert "English (UK)" not in labels


def test_voxcpm_exposes_thirty_languages():
    eng = VoxCPMEngine(worker_python=Path("x"), worker_script=Path("y"))
    codes = {l["code"] for l in eng.languages()}
    assert len(codes) == 30
    assert {"en", "zh", "th", "vi", "tl"} <= codes


def test_qwen_languages_are_iso():
    codes = [l["code"] for l in QwenEngine().languages()]
    assert codes[0] == "zh"
    assert "en" in codes
    assert qwen_wire_language("zh") == "Chinese"
    assert qwen_wire_language("English") == "English"
    assert qwen_wire_language(None) == "Auto"


def test_recommend_engines_for_language():
    # Thai is VoxCPM + OmniVoice, not Chatterbox.
    ranked = recommend_engines_for_language("th")
    assert ranked[0] == "omnivoice"
    assert "voxcpm" in ranked
    assert "chatterbox" not in ranked

    # Swahili is Chatterbox + VoxCPM + Omni.
    sw = recommend_engines_for_language("sw")
    assert "chatterbox" in sw and "voxcpm" in sw

    # Urdu: OmniVoice first, XTTS second (Urdu-FT path).
    ur = recommend_engines_for_language("ur")
    assert ur[0] == "omnivoice"
    assert "xtts" in ur
    assert ur.index("xtts") < ur.index("voxcpm") if "voxcpm" in ur else True


def test_xtts_exposes_languages():
    from backend.core.engines.xtts_engine import XttsEngine

    eng = XttsEngine(worker_python=Path("x"), worker_script=Path("y"))
    codes = {e["code"] for e in eng.languages()}
    assert "en" in codes and "ur" in codes and "hi" in codes


def test_languages_in_info_dict():
    eng = KokoroEngine()
    assert "languages" in eng.info()
    assert isinstance(eng.info()["languages"], list)


def test_engines_endpoint_includes_languages(monkeypatch):
    from fastapi.testclient import TestClient
    from backend.app import create_app

    app = create_app()
    with TestClient(app) as client:
        resp = client.get("/api/engines")
        assert resp.status_code == 200
        engines = resp.json()["engines"] if isinstance(resp.json(), dict) else resp.json()
        by_name = {e["name"]: e for e in engines}
        assert "languages" in by_name["kokoro"]
        assert {l["code"] for l in by_name["kokoro"]["languages"]} == {
            "en-us",
            "en-gb",
            "ja",
            "zh",
        }
        assert len(by_name["omnivoice"]["languages"]) >= 30
        assert len(by_name["voxcpm"]["languages"]) == 30
        assert by_name["qwen"]["languages"][0]["code"] == "zh"

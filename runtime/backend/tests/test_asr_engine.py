"""WhisperEngine metadata + pure helpers.

Deliberately never calls load(): the suite must not pull 1.6 GB of weights.
"""
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from backend.core.asr import AsrRequest, AsrResult, AsrSegment  # noqa: E402
from backend.core.asr.whisper_engine import (  # noqa: E402
    MODEL_ID,
    WhisperEngine,
    _chunks_to_segments,
    _lang_from_token,
)


def test_whisper_metadata():
    e = WhisperEngine()
    assert e.name == "whisper-turbo"
    assert e.sample_rate() == 16000
    assert e.is_loaded() is False
    assert MODEL_ID == "openai/whisper-large-v3-turbo"
    assert e.model_url.endswith("whisper-large-v3-turbo")


def test_lang_from_token():
    assert _lang_from_token("<|en|>") == "en"
    assert _lang_from_token("<|ur|>") == "ur"
    assert _lang_from_token("<|yue|>") == "yue"
    assert _lang_from_token("en") == "en"      # already bare
    assert _lang_from_token(None) == ""
    assert _lang_from_token("") == ""


def test_chunks_to_segments_drops_open_ended_tail():
    """The ASR pipeline emits a final chunk with end=None on a truncated tail."""
    chunks = [
        {"timestamp": (0.0, 2.5), "text": " Hello"},
        {"timestamp": (2.5, 5.0), "text": " world"},
        {"timestamp": (5.0, None), "text": " tail"},
    ]
    segs = _chunks_to_segments(chunks)
    assert len(segs) == 2
    assert segs[0] == AsrSegment(start=0.0, end=2.5, text="Hello")
    assert segs[1].text == "world"


def test_chunks_to_segments_handles_missing_and_empty():
    assert _chunks_to_segments([]) == []
    assert _chunks_to_segments([{"text": "no timestamp"}]) == []
    assert _chunks_to_segments([{"timestamp": (0.0, 1.0), "text": "   "}]) == []


def test_asr_dataclass_defaults():
    r = AsrRequest(audio_path="x.wav")
    assert r.language is None and r.timestamps is False
    res = AsrResult(text="hi", language="en", duration_sec=1.0, inference_ms=5)
    assert res.segments == []


def test_languages_available_before_the_model_loads():
    """Regression: the UI's language picker is populated from /api/asr/status,
    which is hit long before the weights load lazily on first transcription."""
    e = WhisperEngine()
    assert e.is_loaded() is False
    langs = e.languages()
    assert len(langs) > 90
    codes = {lang["code"] for lang in langs}
    assert {"en", "ur", "hi", "zh"} <= codes
    assert all(lang["label"] for lang in langs)


def test_whisper_is_not_a_tts_engine():
    """Whisper must never surface in the TTS engine selector."""
    from backend.core.engines import Engine

    assert not issubclass(WhisperEngine, Engine)


def test_asr_catalog_manager_lists_tiers(tmp_path):
    from backend.core.asr.engine_manager import AsrEngineManager

    mgr = AsrEngineManager(device_request="cpu", state_dir=tmp_path)
    names = mgr.list_names()
    assert names[0] == "whisper-tiny"
    assert "whisper-turbo" in names and "whisper-large-v3" in names
    assert "whisper-urdu-turbo" in names and "whisper-urdu" in names
    urdu = mgr.get_engine("whisper-urdu-turbo")
    assert getattr(urdu, "_specialized_language", None) == "ur"
    assert urdu._model_id == "kingabzpro/whisper-large-v3-turbo-urdu"
    mgr.activate("whisper-small")
    assert mgr.active_name == "whisper-small"
    assert (tmp_path / ".last_asr").read_text(encoding="utf-8").strip() == "whisper-small"
    # Legacy key maps to turbo
    mgr.activate("whisper")
    assert mgr.active_name == "whisper-turbo"

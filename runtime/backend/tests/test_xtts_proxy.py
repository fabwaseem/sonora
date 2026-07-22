"""Tests for the XTTS proxy engine using a STUB worker + message builder.

No real coqui-tts is required: we point the proxy at a tiny stub worker run by
the MAIN venv's Python, speaking the same JSON protocol.
"""

import sys
import textwrap
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

import pytest  # noqa: E402

from backend.core.engines import EngineSynthRequest  # noqa: E402
from backend.core.engines.xtts_engine import XttsEngine  # noqa: E402

_STUB_WORKER = textwrap.dedent('''
    import json, sys, wave
    def reply(o): sys.stdout.write(json.dumps(o)+"\\n"); sys.stdout.flush()
    for line in sys.stdin:
        line = line.strip()
        if not line: continue
        req = json.loads(line)
        op = req.get("op")
        if op == "load":
            reply({"ok": True, "device": "cpu"})
        elif op == "synth":
            with wave.open(req["out_wav"], "wb") as w:
                w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000)
                w.writeframes(b"\\x00\\x00" * 100)
            reply({"ok": True, "sample_rate": 24000, "duration_sec": 100/24000, "inference_ms": 11})
        elif op == "shutdown":
            reply({"ok": True}); break
        else:
            reply({"ok": False, "error": "bad op"})
''')


def _make_stub_engine(tmp_path: Path) -> XttsEngine:
    stub = tmp_path / "stub_worker.py"
    stub.write_text(_STUB_WORKER, encoding="utf-8")
    return XttsEngine(worker_python=Path(sys.executable), worker_script=stub)


def test_capabilities():
    eng = XttsEngine(worker_python=Path("x"), worker_script=Path("y"))
    assert eng.name == "xtts"
    assert eng.sample_rate() == 24000
    assert eng.max_speakers() == 1
    assert eng.supports_voice_cloning() is True
    assert eng.supports_streaming() is False
    assert eng.supports_voice_modes() is False
    assert eng.default_cfg_scale() is None
    assert eng.available_voices() == []
    codes = {e["code"] for e in eng.languages()}
    assert "en" in codes
    assert "ur" in codes
    assert "hi" in codes


def test_build_synth_msg_clone():
    eng = XttsEngine(worker_python=Path("x"), worker_script=Path("y"))
    req = EngineSynthRequest(
        text="hello",
        voice_id="v",
        reference_audio="/ref.wav",
        language_id="ur",
        speed=1.1,
    )
    msg = eng._build_synth_msg(req, "/out.wav")
    assert msg["op"] == "synth"
    assert msg["text"] == "hello"
    assert msg["ref_audio"] == "/ref.wav"
    assert msg["language"] == "ur"
    assert msg["speed"] == 1.1
    assert msg["out_wav"] == "/out.wav"


def test_build_synth_msg_maps_zh_to_zh_cn():
    eng = XttsEngine(worker_python=Path("x"), worker_script=Path("y"))
    req = EngineSynthRequest(
        text="ni hao",
        voice_id="v",
        reference_audio="/ref.wav",
        language_id="zh",
    )
    msg = eng._build_synth_msg(req, "/out.wav")
    assert msg["language"] == "zh-cn"


def test_build_synth_msg_requires_reference():
    eng = XttsEngine(worker_python=Path("x"), worker_script=Path("y"))
    req = EngineSynthRequest(text="hi", voice_id="v")
    with pytest.raises(ValueError, match="reference"):
        eng._build_synth_msg(req, "/out.wav")


def test_load_then_synthesize_with_stub(tmp_path):
    eng = _make_stub_engine(tmp_path)
    assert eng.is_loaded() is False
    eng.load()
    assert eng.is_loaded() is True
    ref = tmp_path / "ref.wav"
    ref.write_bytes(b"RIFF")
    req = EngineSynthRequest(
        text="hello",
        voice_id="v",
        reference_audio=str(ref),
        language_id="en",
    )
    result = eng.synthesize(req)
    assert result.sample_rate == 24000
    assert result.wav_bytes[:4] == b"RIFF"
    eng.unload()
    assert eng.is_loaded() is False


def test_load_raises_when_venv_missing(tmp_path):
    eng = XttsEngine(
        worker_python=tmp_path / "no" / "such" / "python.exe",
        worker_script=tmp_path / "missing_worker.py",
    )
    with pytest.raises(RuntimeError) as exc:
        eng.load()
    assert "studio.py" in str(exc.value)


def test_installed_flag_requires_ready_marker(tmp_path):
    venv = tmp_path / "venv-xtts"
    (venv / "Scripts").mkdir(parents=True)
    py = venv / "Scripts" / "python.exe"
    py.write_text("", encoding="utf-8")
    eng = XttsEngine(worker_python=py, worker_script=tmp_path / "w.py")
    assert eng.installed() is False
    (venv / ".xtts-ready").write_text("ok", encoding="utf-8")
    assert eng.installed() is True


def test_engine_manager_registers_xtts(tmp_path):
    from backend.core.engine_manager import EngineManager

    em = EngineManager(
        default_engine="vibevoice",
        voices_dir=tmp_path / "voices",
        uploads_dir=tmp_path / "uploads",
        model_id="vibevoice/VibeVoice-1.5B",
        device_request="cpu",
        state_dir=tmp_path,
    )
    names = [e.name for e in em.list_engines()]
    assert "xtts" in names
    eng = em.get_engine("xtts")
    assert eng.display_name == "XTTS v2 Urdu-FT"
    assert "installed" in eng.info()

"""Unit tests for speaker diarization helpers (no WavLM / Whisper weights)."""

import sys
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from backend.core.asr import AsrResult, AsrSegment  # noqa: E402
from backend.core.asr.diarize import (  # noqa: E402
    SpeakerTurn,
    align_text_to_turns,
    cluster_embeddings,
    format_diarized_text,
    speech_regions,
    timeline_to_turns,
)


def test_format_diarized_text_groups_by_speaker():
    segs = [
        AsrSegment(0, 1, "Hello", speaker="Speaker 0"),
        AsrSegment(1, 2, "there.", speaker="Speaker 0"),
        AsrSegment(2, 3, "Hi!", speaker="Speaker 1"),
    ]
    text = format_diarized_text(segs)
    assert text == "[Speaker 0]\nHello\nthere.\n\n[Speaker 1]\nHi!"


def test_polish_letter_spelling():
    from backend.core.asr.diarize import polish_turn_text

    assert polish_turn_text("P E T E R S O N. I booked it") == (
        "P-E-T-E-R-S-O-N. I booked it"
    )
    assert "key card" in polish_turn_text("Here's your keycard.")


def test_coalesce_same_speaker_short_gap():
    from backend.core.asr.diarize import coalesce_same_speaker_turns

    turns = [
        SpeakerTurn(0.0, 1.0, 0),
        SpeakerTurn(1.4, 2.0, 0),  # 0.4s gap → merge
        SpeakerTurn(3.5, 4.0, 1),  # 1.5s + different sp → keep
        SpeakerTurn(4.3, 5.0, 1),  # 0.3s → merge
    ]
    out = coalesce_same_speaker_turns(turns, max_gap=1.15)
    assert len(out) == 2
    assert out[0] == SpeakerTurn(0.0, 2.0, 0)
    assert out[1] == SpeakerTurn(3.5, 5.0, 1)


def test_cluster_embeddings_separates_two_clear_groups():
    rng = np.random.default_rng(0)
    a = rng.normal(size=(4, 16))
    a = a / np.linalg.norm(a, axis=1, keepdims=True)
    b = rng.normal(size=(4, 16))
    b = b / np.linalg.norm(b, axis=1, keepdims=True)
    a = a + np.array([3.0] + [0.0] * 15)
    b = b + np.array([-3.0] + [0.0] * 15)
    embeds = np.vstack([a, b])
    labels = cluster_embeddings(embeds, min_speakers=1, max_speakers=4)
    assert labels.shape == (8,)
    assert set(labels[:4]) == {0}
    assert set(labels[4:]) == {1}


def test_cluster_embeddings_identical_vectors_one_speaker():
    row = np.ones(8, dtype=np.float64)
    embeds = np.stack([row, row, row], axis=0)
    labels = cluster_embeddings(embeds, min_speakers=1, max_speakers=4)
    assert list(labels) == [0, 0, 0]


def test_align_text_to_turns_splits_on_duration():
    text = "Hello there friend. How are you today? I am fine thanks."
    turns = [
        SpeakerTurn(0.0, 2.0, 0),
        SpeakerTurn(2.0, 4.0, 1),
        SpeakerTurn(4.0, 6.0, 0),
    ]
    segs = align_text_to_turns(text, turns)
    assert len(segs) >= 2
    assert segs[0].speaker == "Speaker 0"
    assert segs[1].speaker == "Speaker 1"


def test_timeline_breaks_across_long_silence():
    """Narrator→dialogue gap must not become one continuous turn."""
    mids = np.array([1.5, 2.5, 10.0, 11.0, 12.0])
    labels = np.array([0, 0, 1, 1, 2])
    regions = [(1.0, 3.5), (9.0, 13.0)]
    turns = timeline_to_turns(mids, labels, regions, silence_break=0.55)
    assert len(turns) >= 2
    # No turn may bridge the long silence between regions.
    for t in turns:
        assert not (t.start < 4.0 and t.end > 8.0)


def test_speech_regions_merges_close_blips():
    # Synthetic: speech, short gap, speech, long gap, speech
    sr = 16000
    wav = np.zeros(sr * 6, dtype=np.float32)
    wav[int(0.5 * sr) : int(1.2 * sr)] = 0.1
    wav[int(1.4 * sr) : int(2.0 * sr)] = 0.1  # 0.2s gap → merge
    wav[int(4.0 * sr) : int(5.0 * sr)] = 0.1  # long gap → separate
    regions = speech_regions(wav, merge_gap=0.35, min_dur=0.2)
    assert len(regions) == 2
    assert regions[0][1] < 3.0
    assert regions[1][0] > 3.5


def test_diarize_transcribe_monkeypatched(monkeypatch, tmp_path):
    """Service uses per-turn ASR path when diarize=True."""
    import soundfile as sf

    from backend.core.asr import diarize as diarize_mod
    from backend.core.gpu_gate import GpuGate
    from backend.services.asr_cache import AsrCache
    from backend.services.transcribe import AsrService

    def fake_diarize(wav, transcribe_fn, **kw):
        return [
            AsrSegment(0.0, 1.0, "hello", speaker="Speaker 0"),
            AsrSegment(1.0, 2.0, "world", speaker="Speaker 1"),
        ]

    monkeypatch.setattr(diarize_mod, "diarize_transcribe", fake_diarize)

    class _Stub:
        name = "stub"
        calls = 0

        def is_loaded(self):
            return True

        def load(self):
            pass

        def downloaded(self):
            return True

        def sample_rate(self):
            return 16000

        def languages(self):
            return []

        def transcribe(self, req):
            type(self).calls += 1
            return AsrResult(
                text="should not be used for diarize path",
                language="en",
                duration_sec=2.0,
                inference_ms=1,
                segments=[],
            )

    wav = tmp_path / "a.wav"
    sf.write(wav, np.zeros(16000 * 2, dtype=np.float32), 16000)
    svc = AsrService(
        engine=_Stub(),
        gate=GpuGate(timeout_s=10),
        cache=AsrCache(tmp_path / "c"),
    )
    r = svc.transcribe_file(str(wav), diarize=True)
    assert r.diarized is True
    assert r.segments[0]["speaker"] == "Speaker 0"
    assert r.segments[1]["speaker"] == "Speaker 1"
    assert "[Speaker 0]" in r.text and "[Speaker 1]" in r.text
    # Full-file engine.transcribe is skipped on the diarize path.
    assert _Stub.calls == 0

"""Tests for OpenWhispr-style dictation cleanup helpers."""

from __future__ import annotations

from backend.services.dictate_cleanup import (
    build_system_prompt,
    cleanup_with_ollama,
    wrap_transcript,
)


def test_wrap_transcript():
    assert "<transcript>" in wrap_transcript("hello")
    assert "hello" in wrap_transcript("hello")


def test_build_system_prompt_includes_dictionary_and_context():
    prompt = build_system_prompt(
        known_words=["Sonora", "Prisma"],
        app="Code.exe",
        title="sonora-app — Cursor",
        language="en",
        tone="coding",
    )
    assert "Sonora" in prompt
    assert "Prisma" in prompt
    assert "Code.exe" in prompt
    assert "coding" in prompt
    assert "never answer" in prompt.lower() or "NEVER TALKING" in prompt


def test_cleanup_without_ollama_returns_original(monkeypatch):
    def boom(*_a, **_k):
        raise OSError("offline")

    monkeypatch.setattr(
        "backend.services.dictate_cleanup.urllib.request.urlopen",
        boom,
    )
    out = cleanup_with_ollama("um hello world", model="missing")
    assert out["text"] == "um hello world"
    assert out["used_llm"] is False

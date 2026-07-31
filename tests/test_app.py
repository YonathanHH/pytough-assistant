"""Smoke tests for the Streamlit UI (rendering only; no chat submitted)."""

from __future__ import annotations

import pytest

pytest.importorskip("streamlit")

from streamlit.testing.v1 import AppTest

from src.generator import Citation
from src.retrieve import RetrievedChunk

CHUNK_ID = "aaaa1111aaaa1111"
SOURCE = "listing/001_Read_a_LISTING_File.md"
UNVERIFIED_EXPLAINER = (
    "I could not verify a complete answer from the available PyTOUGH knowledge base."
)


def _assistant_message(**overrides):
    message = {
        "role": "assistant",
        "content": "Use t2listing to load a listing file.",
        "citations": [Citation(source_file=SOURCE, section="Load", chunk_id=CHUNK_ID)],
        "confidence": 0.9,
        "insufficient_evidence": False,
        "refusal": None,
        "chunks": [
            RetrievedChunk(
                score=0.8,
                source_file=SOURCE,
                heading_path="Load",
                title="Read a LISTING File",
                source_type="doc-guide",
                authority_level="example",
                version="2026-07-28",
                chunk_id=CHUNK_ID,
                page=None,
                content="Use t2listing to load a listing file.",
            )
        ],
    }
    message.update(overrides)
    return message


def test_app_renders_title_and_sidebar():
    app = AppTest.from_file("app.py", default_timeout=30)
    app.run()

    assert not app.exception
    titles = [item.value for item in app.title]
    assert any("PyTOUGH Assistant" in title for title in titles)

    sidebar_selectboxes = [item.label for item in app.sidebar.selectbox]
    assert "Answer provider" in sidebar_selectboxes
    assert "Chat model" not in sidebar_selectboxes  # default provider is Gemini

    sidebar_sliders = [item.label for item in app.sidebar.slider]
    assert "Retrieved chunks (top-k)" in sidebar_sliders
    assert "Score threshold" in sidebar_sliders

    checkbox_labels = [item.label for item in app.sidebar.checkbox]
    assert "Show retrieved evidence" in checkbox_labels

    button_labels = [item.label for item in app.sidebar.button]
    assert "Clear conversation" in button_labels


def test_app_ollama_provider_shows_chat_model_selector():
    app = AppTest.from_file("app.py", default_timeout=30)
    app.run()
    app.sidebar.selectbox[0].set_value("Ollama (local)").run()

    assert not app.exception
    sidebar_selectboxes = [item.label for item in app.sidebar.selectbox]
    assert "Answer provider" in sidebar_selectboxes
    assert "Chat model" in sidebar_selectboxes


def test_app_clear_conversation_button_runs():
    app = AppTest.from_file("app.py", default_timeout=30)
    app.run()
    assert not app.exception

    app.sidebar.button(key="clear_conversation").click().run()
    assert not app.exception


def test_app_renders_sources_without_chunk_ids():
    app = AppTest.from_file("app.py", default_timeout=30)
    app.session_state["messages"] = [_assistant_message()]
    app.run()

    assert not app.exception
    source_lines = [
        m.value for m in app.markdown if m.value.startswith("- `") and "—" in m.value
    ]
    assert source_lines
    for line in source_lines:
        assert CHUNK_ID not in line

    technical = app.expander[0]
    technical_text = " ".join(c.value for c in technical.caption)
    assert technical.label == "Technical evidence"
    assert "Confidence: High" in technical_text
    assert CHUNK_ID in technical_text


def test_app_renders_citations_and_evidence():
    app = AppTest.from_file("app.py", default_timeout=30)
    app.session_state["messages"] = [_assistant_message()]
    app.run()

    assert not app.exception
    all_markdown = " ".join(m.value for m in app.markdown)
    assert "Use t2listing to load a listing file." in all_markdown
    assert SOURCE in all_markdown

    assert len(app.expander) >= 2
    evidence = app.expander[1]
    assert evidence.label == "Retrieved evidence"
    evidence_text = " ".join(m.value for m in evidence.markdown)
    assert SOURCE in evidence_text
    assert "score 0.800" in evidence_text
    assert CHUNK_ID in evidence_text


def test_app_low_confidence_shows_warning_and_evidence_even_when_hidden():
    message = _assistant_message(
        confidence=0.2, insufficient_evidence=True, refusal="generation_gate"
    )
    app = AppTest.from_file("app.py", default_timeout=30)
    app.run()
    app.sidebar.checkbox[0].set_value(False)  # toggle "Show retrieved evidence" off
    app.session_state["messages"] = [message]
    app.run()

    assert not app.exception
    assert len(app.warning) == 1
    assert app.warning[0].value == UNVERIFIED_EXPLAINER
    assert len(app.expander) >= 2  # technical + evidence still shown when flagged
    evidence = app.expander[1]
    evidence_text = " ".join(m.value for m in evidence.markdown)
    assert SOURCE in evidence_text


def test_app_shows_gemini_key_hint_when_missing(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    app = AppTest.from_file("app.py", default_timeout=30)
    app.run()

    assert not app.exception
    captions = [c.value for c in app.sidebar.caption]
    assert any("GEMINI_API_KEY not set" in c for c in captions)


def test_app_hides_gemini_key_hint_when_set(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "fake-key")
    app = AppTest.from_file("app.py", default_timeout=30)
    app.run()

    assert not app.exception
    captions = [c.value for c in app.sidebar.caption]
    assert not any("GEMINI_API_KEY not set" in c for c in captions)

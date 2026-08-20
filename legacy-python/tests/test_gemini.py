"""Tests for the Gemini provider (SDK mocked; no real API calls)."""

from __future__ import annotations

import pytest

pytest.importorskip("google.genai")
pytest.importorskip("dotenv")

from google.genai import types as real_types

from src.gemini import (
    GEMINI_API_KEY_ENV,
    GEMINI_SETUP_MESSAGE,
    GeminiChatClient,
    build_response_schema,
    ensure_gemini_key,
    gemini_api_key,
    gemini_available,
)


class FakeGenerateContentResponse:
    def __init__(self, parsed=None, text=""):
        self.parsed = parsed
        self.text = text


class FakeModels:
    def __init__(self, response):
        self.response = response
        self.last_generate_content = None

    def generate_content(self, model, contents, config=None):
        self.last_generate_content = {
            "model": model,
            "contents": contents,
            "config": config,
        }
        return self.response


class FakeClient:
    def __init__(self, models, kwargs):
        self.models = models
        self._kwargs = kwargs


class FakeGenAI:
    def __init__(self, response):
        self.models = FakeModels(response)
        self.types = real_types

    def Client(self, **kwargs):
        return FakeClient(self.models, kwargs)


def _patch_genai(monkeypatch, response: FakeGenerateContentResponse) -> FakeModels:
    fake = FakeGenAI(response)
    monkeypatch.setattr("src.gemini.genai", fake)
    return fake.models


def test_gemini_api_key_helpers(monkeypatch):
    monkeypatch.delenv(GEMINI_API_KEY_ENV, raising=False)
    assert gemini_api_key() == ""
    assert not gemini_available()

    monkeypatch.setenv(GEMINI_API_KEY_ENV, "  secret-key  ")
    assert gemini_api_key() == "secret-key"
    assert gemini_available()


def test_ensure_gemini_key_raises_with_setup_message(monkeypatch):
    monkeypatch.delenv(GEMINI_API_KEY_ENV, raising=False)
    with pytest.raises(RuntimeError) as excinfo:
        ensure_gemini_key()
    assert GEMINI_SETUP_MESSAGE in str(excinfo.value)


def test_build_response_schema_fields():
    schema = build_response_schema()
    properties = schema.properties
    assert schema.type.name == "OBJECT"
    assert set(properties) == {
        "answer",
        "citations",
        "confidence",
        "insufficient_evidence",
    }
    assert properties["answer"].type.name == "STRING"
    assert properties["confidence"].type.name == "NUMBER"
    assert properties["insufficient_evidence"].type.name == "BOOLEAN"
    assert properties["citations"].type.name == "ARRAY"
    citation_schema = properties["citations"].items
    assert set(citation_schema.properties) == {
        "source_file",
        "section",
        "chunk_id",
    }
    assert schema.required == ["answer", "confidence", "insufficient_evidence"]


def test_respond_returns_parsed_dict(monkeypatch):
    parsed = {
        "answer": "Use t2listing.",
        "citations": [{"source_file": "a.md", "section": "s", "chunk_id": "id1"}],
        "confidence": 0.9,
        "insufficient_evidence": False,
    }
    models = _patch_genai(monkeypatch, FakeGenerateContentResponse(parsed=parsed))
    client = GeminiChatClient(model="gemini-3.5-flash", api_key="test-key")

    result = client.respond(
        [
            {"role": "system", "content": "You are an assistant."},
            {"role": "user", "content": "How do I read a listing?"},
        ]
    )

    assert result == parsed
    call = models.last_generate_content
    assert call["model"] == "gemini-3.5-flash"
    assert call["config"].response_mime_type == "application/json"
    assert call["config"].response_schema is not None
    assert call["config"].system_instruction == "You are an assistant."
    assert call["contents"] == [
        {"role": "user", "parts": [{"text": "How do I read a listing?"}]}
    ]


def test_respond_falls_back_to_text(monkeypatch):
    models = _patch_genai(monkeypatch, FakeGenerateContentResponse(text="plain text"))
    client = GeminiChatClient(model="gemini-3.5-flash", api_key="test-key")

    result = client.respond([{"role": "user", "content": "q"}])

    assert result == "plain text"
    assert models.last_generate_content is not None


def test_respond_empty_when_no_parsed_or_text(monkeypatch):
    _patch_genai(monkeypatch, FakeGenerateContentResponse(parsed=None, text=""))
    client = GeminiChatClient(model="gemini-3.5-flash", api_key="test-key")

    assert client.respond([{"role": "user", "content": "q"}]) == ""


def test_client_requires_key_when_not_provided(monkeypatch):
    monkeypatch.delenv(GEMINI_API_KEY_ENV, raising=False)
    _patch_genai(monkeypatch, FakeGenerateContentResponse(text=""))
    with pytest.raises(RuntimeError) as excinfo:
        GeminiChatClient(model="gemini-3.5-flash")
    assert GEMINI_SETUP_MESSAGE in str(excinfo.value)

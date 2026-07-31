"""Tests for the answer-generation service (mocked LLM, no network)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from src.config import build_config
from src.generator import (
    FORMATTING_FALLBACK,
    GENERATION_GATE_REFUSAL,
    RETRIEVAL_GATE_REFUSAL,
    Citation,
    OllamaChatClient,
    build_system_prompt,
    build_user_prompt,
    citations_from_answer,
    generate,
    make_chat_client,
    section_label,
)
from src.ingest import run_ingest
from src.retrieve import RetrievedChunk, retrieve
from tests.conftest import LexicalEmbedder

CHUNK_1_ID = "aaaa1111aaaa1111"
CHUNK_2_ID = "bbbb2222bbbb2222"


def make_chunk(
    chunk_id: str = CHUNK_1_ID,
    content: str | None = None,
    source_file: str = "listing/001_What_is_a_LISTING_File.md",
    heading: str = "What is a LISTING File?",
    page: str | None = None,
    score: float = 0.8,
) -> RetrievedChunk:
    return RetrievedChunk(
        score=score,
        source_file=source_file,
        heading_path=heading,
        title=heading,
        source_type="doc-guide",
        authority_level="example",
        version="2026-07-28",
        chunk_id=chunk_id,
        page=page,
        content=(
            content
            if content is not None
            else "A LISTING file stores the printed simulation output. "
            "Use t2listing to read it."
        ),
    )


def make_chunks() -> list[RetrievedChunk]:
    return [
        make_chunk(),
        make_chunk(
            chunk_id=CHUNK_2_ID,
            source_file="workflow/006_read_listing_file.md",
            heading="Step 2 - Load the LISTING File",
            content='results = t2listing("model.listing")',
        ),
    ]


class FakeChatClient:
    """Replaces a chat client; records prompts, returns canned responses."""

    def __init__(self, responses: list[str | dict]) -> None:
        self.responses = list(responses)
        self.calls: list[list[dict]] = []

    def respond(self, messages: list[dict]) -> str | dict:
        self.calls.append(messages)
        return self.responses.pop(0)


def structured_payload(
    answer: str = "",
    citations: list[dict] | None = None,
    confidence: float = 0.9,
    insufficient: bool = False,
) -> dict:
    return {
        "answer": answer
        or "You read it with t2listing [listing/001_What_is_a_LISTING_File.md | "
        "What is a LISTING File? | aaaa1111aaaa1111].",
        "citations": citations
        or [
            {
                "source_file": "listing/001_What_is_a_LISTING_File.md",
                "section": "What is a LISTING File?",
                "chunk_id": CHUNK_1_ID,
            }
        ],
        "confidence": confidence,
        "insufficient_evidence": insufficient,
    }


def structured_response(
    answer: str = "",
    citations: list[dict] | None = None,
    confidence: float = 0.9,
    insufficient: bool = False,
) -> str:
    return json.dumps(structured_payload(answer, citations, confidence, insufficient))


def test_system_prompt_contains_all_required_rules():
    prompt = build_system_prompt().lower()
    required = [
        "pytough assistant",
        "answer only using the retrieved context",
        "[source_file | section | chunk_id]",
        "insufficient_evidence",
        "(inferred)",
        "never invent",
        "do not claim you executed",
        "confidence",
    ]
    for fragment in required:
        assert fragment in prompt


def test_build_user_prompt_contains_query_and_chunks():
    prompt = build_user_prompt("How do I load a listing file?", make_chunks())
    assert "How do I load a listing file?" in prompt
    assert "listing/001_What_is_a_LISTING_File.md" in prompt
    assert CHUNK_1_ID in prompt
    assert "aaaa1111" in prompt


def test_user_prompt_truncates_to_context_budget():
    long_content = "word " * 4000
    prompt = build_user_prompt(
        "q?", [make_chunk(content=long_content)], max_context_chars=500
    )
    assert "[...truncated: context budget]" in prompt
    assert len(prompt) < 1200


def test_citation_format_roundtrip():
    citation = Citation(
        source_file="t2data/003_Read_an_INPUT_File.md",
        section="Read an Existing INPUT File > Purpose",
        chunk_id="5f7eb4bd4f815947",
    )
    text = citation.format()
    assert (
        text
        == "[t2data/003_Read_an_INPUT_File.md | Read an Existing INPUT File > Purpose | 5f7eb4bd4f815947]"
    )
    parsed = citations_from_answer(text, [make_chunk(chunk_id="5f7eb4bd4f815947")])
    assert parsed == [citation]


def test_generate_parses_structured_response():
    config = build_config(raw_dir=Path("unused"))
    fake = FakeChatClient([structured_response(confidence=0.92)])
    result = generate(config, "How do I read a listing?", make_chunks(), fake)

    assert result.answer.startswith("You read it with t2listing")
    assert result.confidence == 0.92
    assert not result.insufficient_evidence
    assert result.refusal is None
    assert len(result.citations) == 1
    assert result.citations[0].chunk_id == CHUNK_1_ID
    assert result.citations[0].source_file == "listing/001_What_is_a_LISTING_File.md"
    assert fake.calls[0][0]["role"] == "system"
    assert "PyTOUGH Assistant" in fake.calls[0][0]["content"]


def test_generate_accepts_dict_response():
    config = build_config(raw_dir=Path("unused"))
    fake = FakeChatClient([structured_payload(confidence=0.88)])
    result = generate(config, "q?", make_chunks(), fake)

    assert result.answer.startswith("You read it with t2listing")
    assert result.confidence == 0.88
    assert result.citations[0].chunk_id == CHUNK_1_ID
    assert result.raw_response.startswith("{")


def test_generate_parses_fenced_json():
    config = build_config(raw_dir=Path("unused"))
    raw = "```json\n" + structured_response(confidence=0.7) + "\n```"
    fake = FakeChatClient([raw])
    result = generate(config, "q?", make_chunks(), fake)

    assert result.confidence == 0.7
    assert result.answer.startswith("You read it with t2listing")


def test_generate_formatting_fallback_on_malformed_output():
    config = build_config(raw_dir=Path("unused"))
    fake = FakeChatClient(['{"answer": "oops", citations: ['])
    result = generate(config, "q?", make_chunks(), fake)

    assert result.answer == FORMATTING_FALLBACK
    assert result.refusal == "formatting_failure"
    assert result.insufficient_evidence
    assert "oops" not in result.answer


def test_generate_formatting_fallback_on_empty_output():
    config = build_config(raw_dir=Path("unused"))
    fake = FakeChatClient([""])
    result = generate(config, "q?", make_chunks(), fake)

    assert result.answer == FORMATTING_FALLBACK
    assert result.refusal == "formatting_failure"


def test_generate_plain_text_fallback_extracts_inline_citations():
    config = build_config(raw_dir=Path("unused"))
    raw = (
        "Use t2listing to read it "
        "[listing/001_What_is_a_LISTING_File.md | What is a LISTING File? | "
        "aaaa1111aaaa1111]. "
        "See also [workflow/006_read_listing_file.md | Step 2 - Load the LISTING File | "
        "bbbb2222bbbb2222]."
    )
    fake = FakeChatClient([raw])
    result = generate(config, "q?", make_chunks(), fake)

    assert result.answer == raw
    assert result.confidence == 0.5
    assert len(result.citations) == 2
    assert result.citations[0].chunk_id == CHUNK_1_ID
    assert result.citations[1].chunk_id == CHUNK_2_ID


def test_generate_retrieval_gate_refuses_without_chunks():
    config = build_config(raw_dir=Path("unused"))
    fake = FakeChatClient([])
    result = generate(config, "q?", [], fake)

    assert result.answer == RETRIEVAL_GATE_REFUSAL
    assert result.refusal == "retrieval_gate"
    assert result.insufficient_evidence
    assert result.confidence == 0.0
    assert fake.calls == []


def test_generate_keeps_answer_and_flags_insufficient():
    config = build_config(raw_dir=Path("unused"))
    fake = FakeChatClient([structured_response(insufficient=True)])
    result = generate(config, "q?", make_chunks(), fake)

    assert result.answer.startswith("You read it with t2listing")
    assert result.refusal == "generation_gate"
    assert result.insufficient_evidence
    assert result.confidence == 0.9
    assert len(result.citations) == 1


def test_make_chat_client_ollama():
    config = build_config(raw_dir=Path("unused"))
    client = make_chat_client(config, provider="ollama")
    assert isinstance(client, OllamaChatClient)
    assert client.model == config.chat_model


def test_make_chat_client_gemini_requires_key(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    config = build_config(raw_dir=Path("unused"))
    with pytest.raises(RuntimeError):
        make_chat_client(config, provider="gemini")


def test_make_chat_client_unknown_provider():
    config = build_config(raw_dir=Path("unused"))
    with pytest.raises(ValueError):
        make_chat_client(config, provider="nope")


def test_generate_grounding_catches_invented_api():
    config = build_config(raw_dir=Path("unused"))
    answer = (
        "Call frobnicate_results(mesh) to finish "
        "[listing/001_What_is_a_LISTING_File.md | What is a LISTING File? | "
        "aaaa1111aaaa1111]."
    )
    fake = FakeChatClient([structured_response(answer=answer)])
    result = generate(config, "q?", make_chunks(), fake)

    assert result.answer == GENERATION_GATE_REFUSAL
    assert result.refusal == "grounding_gate"
    assert result.insufficient_evidence
    assert result.confidence == 0.0
    assert result.grounding_violations == ["frobnicate_results"]
    assert "frobnicate_results" not in result.answer


def test_generate_grounding_allows_documented_identifiers():
    config = build_config(raw_dir=Path("unused"))
    answer = (
        "Use t2listing(results) to load "
        "[listing/001_What_is_a_LISTING_File.md | What is a LISTING File? | "
        "aaaa1111aaaa1111]."
    )
    chunks = [
        make_chunk(
            content="A LISTING file stores printed simulation output. "
            "Use t2listing(results) to load it."
        )
    ]
    fake = FakeChatClient([structured_response(answer=answer)])
    result = generate(config, "q?", chunks, fake)

    assert result.grounding_violations == []
    assert result.refusal is None
    assert "t2listing" in result.answer


def test_generate_drops_citations_not_in_retrieved_chunks():
    config = build_config(raw_dir=Path("unused"))
    bogus = [
        {
            "source_file": "invented/never_retrieved.md",
            "section": "Nowhere",
            "chunk_id": "ffffffffffffffff",
        }
    ]
    answer = "An answer with no inline citations to valid chunks."
    fake = FakeChatClient([structured_response(answer=answer, citations=bogus)])
    result = generate(config, "q?", make_chunks(), fake)

    assert result.citations == []


def test_generate_clamps_confidence():
    config = build_config(raw_dir=Path("unused"))
    fake = FakeChatClient([structured_response(confidence=1.7)])
    assert generate(config, "q?", make_chunks(), fake).confidence == 1.0

    fake = FakeChatClient([structured_response(confidence=-0.4)])
    assert generate(config, "q?", make_chunks(), fake).confidence == 0.0


def test_section_label_includes_page_when_present():
    assert section_label(make_chunk(page="12")) == "What is a LISTING File? (page 12)"
    assert section_label(make_chunk(page=None)) == "What is a LISTING File?"


def test_generate_end_to_end_with_retrieval(tiny_corpus, tmp_path):
    listing = tiny_corpus / "listing" / "001_Read_a_LISTING_File.md"
    listing.parent.mkdir(parents=True, exist_ok=True)
    listing.write_text(
        "# Read a LISTING File\n\n## Load\n\nUse t2listing to load a listing file.\n",
        encoding="utf-8",
    )

    config = build_config(raw_dir=tiny_corpus, chroma_dir=tmp_path / "chroma")
    import chromadb

    client = chromadb.PersistentClient(path=str(tmp_path / "chroma"))
    run_ingest(config, LexicalEmbedder(), client)
    retrieval = retrieve(
        config,
        "How do I load a TOUGH2 listing file?",
        LexicalEmbedder(),
        client,
    )
    assert retrieval.evidence_found

    top = retrieval.chunks[0]
    fake = FakeChatClient(
        [
            structured_response(
                answer=(
                    "Use t2listing to load it "
                    f"[{top.source_file} | {top.heading_path} | {top.chunk_id}]."
                ),
                citations=[
                    {
                        "source_file": top.source_file,
                        "section": top.heading_path,
                        "chunk_id": top.chunk_id,
                    }
                ],
            )
        ]
    )
    result = generate(
        config, "How do I load a TOUGH2 listing file?", retrieval.chunks, fake
    )

    assert result.refusal is None
    assert not result.insufficient_evidence
    assert result.citations
    assert result.citations[0].chunk_id == top.chunk_id
    assert result.answer.startswith("Use t2listing to load it")


def test_generate_cli_help_runs():
    import subprocess
    import sys

    result = subprocess.run(
        [sys.executable, "-m", "src.generate", "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0
    assert "--min-score" in result.stdout
    assert "--provider" in result.stdout
    assert "--json" in result.stdout

"""Tests for the retrieval inspection tool."""

from __future__ import annotations

from pathlib import Path

from src.config import build_config
from src.ingest import run_ingest
from src.retrieve import format_result, retrieve
from tests.conftest import LexicalEmbedder


def _client(chroma_dir: Path):
    import chromadb

    return chromadb.PersistentClient(path=str(chroma_dir))


def _ingest(tiny_corpus: Path, tmp_path: Path):
    config = build_config(raw_dir=tiny_corpus, chroma_dir=tmp_path / "chroma")
    run_ingest(config, LexicalEmbedder(), _client(tmp_path / "chroma"))
    return config


def _add_listing_fixture(tiny_corpus: Path) -> None:
    path = tiny_corpus / "listing" / "001_Read_a_LISTING_File.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "# Read a LISTING File\n\n## Load\n\nUse t2listing to load a listing file.\n\n"
        "## Purpose\n\nInspect simulation results.\n",
        encoding="utf-8",
    )


def test_known_query_retrieves_listing_fixture(tiny_corpus, tmp_path):
    _add_listing_fixture(tiny_corpus)
    config = _ingest(tiny_corpus, tmp_path)

    result = retrieve(
        config,
        "How do I load a TOUGH2 listing file?",
        LexicalEmbedder(),
        _client(tmp_path / "chroma"),
    )

    assert result.evidence_found
    top = result.chunks[0]
    assert top.source_file == "listing/001_Read_a_LISTING_File.md"
    assert "Load" in top.heading_path
    assert top.score >= 0.45
    assert top.chunk_id
    assert top.excerpt


def test_below_threshold_is_no_evidence(tiny_corpus, tmp_path):
    config = _ingest(tiny_corpus, tmp_path)

    result = retrieve(
        config,
        "quantum chromodynamics lecture notes",
        LexicalEmbedder(),
        _client(tmp_path / "chroma"),
    )

    assert not result.evidence_found
    assert result.chunks == []
    assert "NO_EVIDENCE" in format_result(result)


def test_empty_index_reports_no_evidence(tmp_path):
    empty = tmp_path / "empty"
    empty.mkdir(exist_ok=True)
    config = build_config(raw_dir=empty, chroma_dir=tmp_path / "chroma")

    result = retrieve(
        config, "anything", LexicalEmbedder(), _client(tmp_path / "chroma")
    )

    assert result.index_empty
    assert not result.evidence_found
    assert "NO_EVIDENCE" in format_result(result)


def test_chunks_sorted_by_score_descending(tiny_corpus, tmp_path):
    config = _ingest(tiny_corpus, tmp_path)

    result = retrieve(
        config, "block connection", LexicalEmbedder(), _client(tmp_path / "chroma")
    )

    scores = [chunk.score for chunk in result.chunks]
    assert scores == sorted(scores, reverse=True)
    assert len(result.chunks) <= 5


def test_format_result_contains_all_fields(tiny_corpus, tmp_path):
    _add_listing_fixture(tiny_corpus)
    config = _ingest(tiny_corpus, tmp_path)

    result = retrieve(
        config,
        "How do I load a TOUGH2 listing file?",
        LexicalEmbedder(),
        _client(tmp_path / "chroma"),
    )
    text = format_result(result)

    assert "Evidence: FOUND" in text
    assert "score=" in text
    assert "listing/001_Read_a_LISTING_File.md" in text
    assert "chunk_id:" in text
    assert "excerpt:" in text


def test_retrieve_cli_help_runs():
    import subprocess
    import sys

    result = subprocess.run(
        [sys.executable, "-m", "src.retrieve", "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0
    assert "--min-score" in result.stdout

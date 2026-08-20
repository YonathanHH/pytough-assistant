"""Tests for chunking and chunk metadata."""

from __future__ import annotations

from itertools import pairwise
from pathlib import Path

from src.chunker import (
    chunk_document,
    code_sections,
    heading_sections,
    make_chunk_id,
    split_long,
)
from src.parse import read_document

VERSION = "2026-07-31"


def _chunks(tiny_corpus: Path, rel: str, **kwargs):
    doc = read_document(tiny_corpus / rel, tiny_corpus)
    return chunk_document(doc, VERSION, **kwargs)


def test_doc_guide_sections(tiny_corpus):
    chunks = _chunks(tiny_corpus, "getting-started/001_Intro.md")
    assert [c.heading_path for c in chunks] == [
        "Introduction > Purpose",
        "Introduction > Usage",
    ]
    assert chunks[0].content == "Teach PyTOUGH basics."
    assert chunks[1].content == "Import and go."
    assert all(c.chunk_id for c in chunks)
    assert all(c.page is None for c in chunks)


def test_glossary_single_chunk(tiny_corpus):
    chunks = _chunks(tiny_corpus, "glossary/001_block.md")
    assert len(chunks) == 1
    assert chunks[0].heading_path == "Block"
    assert "A block is a unit." in chunks[0].content
    assert chunks[0].authority_level == "example"


def test_workflow_tolerant_headings(tiny_corpus):
    chunks = _chunks(tiny_corpus, "workflow/001_run.md")
    assert [c.heading_path for c in chunks] == [
        "Run a Model > Problem",
        "Goal",
        "Step 1",
    ]


def test_api_index_single_chunk(tiny_corpus):
    chunks = _chunks(tiny_corpus, "source_code/API_INDEX.md")
    assert len(chunks) == 1
    assert chunks[0].heading_path == "PyTOUGH API Index"
    assert chunks[0].authority_level == "authoritative"


def test_raw_code_class_and_def_split(tiny_corpus):
    chunks = _chunks(tiny_corpus, "source_code/t2tiny.md")
    assert [c.heading_path for c in chunks] == [
        "t2tiny > module docstring",
        "t2tiny > def helper(x):",
        "t2tiny > class Toy:",
    ]
    assert all(c.authority_level == "authoritative" for c in chunks)


def test_code_sections_fallback_whole_file():
    sections = code_sections("only text, no declarations")
    assert sections == [("module", "only text, no declarations")]


def test_chunk_id_stable_across_body_edits():
    base = make_chunk_id("a.md", "Intro > Purpose")
    assert make_chunk_id("a.md", "Intro > Purpose") == base
    assert make_chunk_id("a.md", "Intro > Purpose", part=1) != base
    assert make_chunk_id("a.md", "Intro > Renamed") != base
    assert make_chunk_id("b.md", "Intro > Purpose") != base


def test_duplicate_headings_disambiguated(tiny_corpus):
    path = tiny_corpus / "getting-started" / "002_Dup.md"
    path.write_text(
        "# Dup\n\n## Example\n\none\n\n## Example\n\ntwo\n", encoding="utf-8"
    )
    chunks = _chunks(tiny_corpus, "getting-started/002_Dup.md")
    assert [c.heading_path for c in chunks] == ["Dup > Example", "Dup > Example (2)"]
    assert len({c.chunk_id for c in chunks}) == 2


def test_long_section_split_with_overlap(tiny_corpus):
    path = tiny_corpus / "listing" / "long.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "# Long\n\n## Section\n\n"
        + "\n\n".join(f"paragraph number {i} of many words" for i in range(10))
        + "\n",
        encoding="utf-8",
    )
    chunks = _chunks(tiny_corpus, "listing/long.md", max_chars=60, overlap_chars=20)
    assert len(chunks) > 1
    assert all(c.heading_path == "Long > Section" for c in chunks)
    assert len({c.chunk_id for c in chunks}) == len(chunks)
    for first, second in pairwise(chunks):
        assert second.content[:20] in first.content


def test_heading_sections_ignores_content_before_first_heading():
    sections = heading_sections("preamble\n\n# One\n\na\n\n## Two\n\nb\n")
    assert [path for path, _ in sections] == ["One", "One > Two"]
    assert sections[0][1] == "a"
    assert sections[1][1] == "b"


def test_split_long_single_paragraph():
    pieces = split_long("short text", max_chars=1000, overlap_chars=100)
    assert pieces == ["short text"]

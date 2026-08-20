"""Tests for document parsing and metadata extraction."""

from __future__ import annotations

from pathlib import Path

from src.parse import (
    authority_for,
    classify,
    first_h1,
    normalize_newlines,
    read_document,
    split_frontmatter,
)


def _read(tiny_corpus: Path, rel: str):
    return read_document(tiny_corpus / rel, tiny_corpus)


def test_crlf_normalized(tiny_corpus):
    doc = _read(tiny_corpus, "getting-started/001_Intro.md")
    assert "\r" not in doc.text
    assert "\n" in doc.text


def test_normalize_newlines():
    assert normalize_newlines("a\r\nb\rc") == "a\nb\nc"


def test_frontmatter_title(tiny_corpus):
    doc = _read(tiny_corpus, "glossary/001_block.md")
    assert doc.title == "Block"


def test_title_falls_back_to_h1(tiny_corpus):
    doc = _read(tiny_corpus, "getting-started/001_Intro.md")
    assert doc.title == "Introduction"


def test_frontmatter_stripped_from_body(tiny_corpus):
    doc = _read(tiny_corpus, "glossary/001_block.md")
    assert doc.text.startswith("# What is a Block?")
    assert "title: Block" not in doc.text


def test_source_file_and_section(tiny_corpus):
    doc = _read(tiny_corpus, "getting-started/001_Intro.md")
    assert doc.source_file == "getting-started/001_Intro.md"
    assert doc.section == "getting-started"


def test_source_type_mapping():
    assert classify("getting-started", "a.md") == "doc-guide"
    assert classify("glossary", "a.md") == "doc-glossary"
    assert classify("source_code", "API_INDEX.md") == "api-index"
    assert classify("source_code", "mulgrids.md") == "raw-code"
    assert classify("workflow", "a.md") == "doc-guide"


def test_authority_levels():
    assert authority_for("api-index") == "authoritative"
    assert authority_for("raw-code") == "authoritative"
    assert authority_for("doc-guide") == "example"
    assert authority_for("doc-glossary") == "example"


def test_raw_code_is_raw_code(tiny_corpus):
    doc = _read(tiny_corpus, "source_code/t2tiny.md")
    assert doc.source_type == "raw-code"
    assert doc.authority_level == "authoritative"
    assert doc.title == "t2tiny"


def test_split_frontmatter_no_frontmatter():
    meta, body = split_frontmatter("# Intro\n\nBody.\n")
    assert meta == {}
    assert body.startswith("# Intro")


def test_first_h1():
    assert first_h1("## Sub\n# Main\nmore") == "Main"
    assert first_h1("no heading") == ""

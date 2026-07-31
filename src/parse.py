"""Markdown document parsing and metadata extraction."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path


def normalize_newlines(text: str) -> str:
    """Normalize CRLF/CR line endings to LF (the corpus is CRLF)."""
    return text.replace("\r\n", "\n").replace("\r", "\n")


def parse_frontmatter(block: str) -> dict[str, str]:
    """Parse simple ``key: value`` YAML-style frontmatter lines."""
    meta: dict[str, str] = {}
    for line in block.split("\n"):
        match = re.match(r"^([A-Za-z_]\w*):\s*(.*)$", line)
        if match:
            meta[match.group(1)] = match.group(2).strip()
    return meta


def split_frontmatter(text: str) -> tuple[dict[str, str], str]:
    """Return (frontmatter dict, body) when a leading ``---`` block exists."""
    if not text.startswith("---\n"):
        return {}, text
    end = text.find("\n---\n", 4)
    if end == -1:
        return {}, text
    block = text[4:end]
    body = text[end + 5 :].lstrip("\n")
    return parse_frontmatter(block), body


def first_h1(text: str) -> str:
    """Return the first H1 heading text, or an empty string."""
    for line in text.split("\n"):
        match = re.match(r"^#\s+(.*)$", line)
        if match:
            return match.group(1).strip()
    return ""


def classify(section: str, filename: str) -> str:
    """Map a document's section to a ``source_type``."""
    if section == "source_code":
        return "api-index" if filename == "API_INDEX.md" else "raw-code"
    if section == "glossary":
        return "doc-glossary"
    return "doc-guide"


def authority_for(source_type: str) -> str:
    """Only verbatim source and the API index are authoritative."""
    if source_type in ("raw-code", "api-index"):
        return "authoritative"
    return "example"


@dataclass
class ParsedDocument:
    source_file: str
    section: str
    source_type: str
    authority_level: str
    title: str
    frontmatter: dict[str, str] = field(default_factory=dict)
    text: str = ""
    mtime: float = 0.0


def read_document(path: Path, root: Path) -> ParsedDocument:
    """Read a Markdown file into a :class:`ParsedDocument` (never mutates it)."""
    raw = path.read_bytes()
    text = normalize_newlines(raw.decode("utf-8", errors="replace"))
    frontmatter, body = split_frontmatter(text)
    rel = path.relative_to(root).as_posix()
    section = rel.split("/")[0] if "/" in rel else ""
    source_type = classify(section, path.name)
    title = frontmatter.get("title") or first_h1(body) or path.stem
    return ParsedDocument(
        source_file=rel,
        section=section,
        source_type=source_type,
        authority_level=authority_for(source_type),
        title=title,
        frontmatter=frontmatter,
        text=body.strip(),
        mtime=path.stat().st_mtime,
    )
